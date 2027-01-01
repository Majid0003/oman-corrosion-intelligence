// Mission engine: the best order of the stops, battery swaps on the ground, readiness, presets, and the crew brief. Pure calculations.
import { isMeasured } from "./decision.js";
import { INSPECTION_LIMITS, WORK_HOURS, dailyWindows, firstWindow, inspectionBlocker } from "./forecast.js";
import { formatDate, formatDay, formatDuration, formatNumber, getLanguage, pointName, setLanguage, t } from "./i18n.js";
import { MAX_WAYPOINTS, ROBOT, cleanRobot, compass, crawlDistance, crawlerBlocker, planMission } from "./mission.js";

/**
 * Typical planning limits, editable by the crew and never the maker's: spare time (%), steel and air temperature (°C),
 * dew margin for a dry grip (°C), and wind (km/h).
 */
export const LIMITS = { buffer: 10, hot: 60, ambient: 45, ...INSPECTION_LIMITS };
export const LIMIT_RANGES = { buffer: [0, 200], hot: [20, 400], ambient: [20, 60], margin: [0, 10], wind: [5, 120] };
export const cleanLimits = (limits) => Object.fromEntries(Object.entries(LIMITS).map(([name, value]) => {
  const entered = limits?.[name], [low, high] = LIMIT_RANGES[name];
  return [name, Number.isFinite(entered) && entered >= 0 ? Math.min(high, Math.max(low, entered)) : value];
}));

const SLACK = 1e-9;
const climbOf = ({ asset, waypoint }) => (asset.kind === "tank" ? waypoint.z : 0);
const sumOf = (items, value) => items.reduce((sum, item) => sum + value(item), 0);
/** Negative when `a` is better, comparing the first value that differs. */
const compare = (a, b) => {
  const at = a.findIndex((value, index) => Math.abs(value - b[index]) > SLACK);
  return at < 0 ? 0 : a[at] - b[at];
};

// ---------------------------------------------------------------- Batteries

/** Extra seconds of swapping before stop `i` inside one asset: down, round the base, mount again, and up, less the direct way. */
function splitCost(stops, i, robot) {
  const [from, to] = [stops[i - 1], stops[i]];
  const { crawl, carried, total } = planMission([from.waypoint, to.waypoint], [from.asset], robot, new Set([1]));
  const direct = planMission([from.waypoint, to.waypoint], [from.asset], robot);
  const metres = crawl - direct.crawl;
  return { seconds: total - direct.total, crawl: metres, carried: carried - direct.carried, energy: ((metres / robot.speed) * robot.power) / 3600 };
}

/**
 * `planMission` with its battery swaps placed. Packs are changed on the ground only, so every pack must cover its climb,
 * its stops and its way back down within `pack × usable`. All ways of cutting the route are compared: first the fewest swaps
 * inside an asset, then the fewest packs, then the least extra time. A single stop beyond one pack cannot be cut and is
 * returned in `overruns`. Mounting and carrying use no robot energy here.
 */
export function powerPlan(waypoints, assets, entered = ROBOT) {
  const robot = cleanRobot(entered), direct = planMission(waypoints, assets, robot), { stops } = direct;
  const budget = robot.pack * robot.usable, perMetre = robot.power / 3600 / robot.speed, perStop = (robot.power * robot.dwell) / 3600;
  const count = stops.length;
  const same = (i) => i > 0 && stops[i].asset === stops[i - 1].asset;
  const split = stops.map((_, i) => (same(i) ? splitCost(stops, i, robot) : null));
  const move = stops.map((stop, i) => (same(i) ? crawlDistance(stop.asset, stops[i - 1].waypoint, stop.waypoint) : climbOf(stop) + (i ? climbOf(stops[i - 1]) : 0)));
  // best[j] is the cheapest way to finish the first j stops, as [swaps inside an asset, packs, extra seconds].
  const best = [[0, 0, 0], ...Array(count).fill(null)], start = Array(count + 1).fill(0);
  for (let i = 0; i < count; i += 1) {
    const cost = split[i] ? [best[i][0] + 1, best[i][1] + 1, best[i][2] + split[i].seconds] : [best[i][0], best[i][1] + 1, best[i][2]];
    let energy = climbOf(stops[i]) * perMetre;
    for (let j = i; j < count; j += 1) {
      energy += (j > i ? move[j] * perMetre : 0) + perStop;
      if (j > i && energy + climbOf(stops[j]) * perMetre > budget + SLACK) break;
      // On a tie the later swap wins, so each pack is used before it is changed.
      if (!best[j + 1] || compare(cost, best[j + 1]) <= 0) { best[j + 1] = cost; start[j + 1] = i; }
    }
  }
  const firsts = [];
  for (let end = count; end > 0; end = start[end]) firsts.unshift(start[end]);

  const plan = planMission(waypoints, assets, robot, new Set(firsts.slice(1)));
  const packs = firsts.map((first, n) => {
    const last = (firsts[n + 1] ?? count) - 1;
    const metres = climbOf(stops[first]) + sumOf(move.slice(first + 1, last + 1), (value) => value) + climbOf(stops[last]);
    const energy = metres * perMetre + (last - first + 1) * perStop;
    return { first, last, crawl: metres, energy, share: energy / budget, overrun: energy > budget + SLACK };
  });
  const swaps = packs.slice(1).map(({ first }) => ({ before: first, asset: stops[first].asset, split: same(first), extra: split[first] }));
  return {
    ...plan, batteries: packs.length, packs, swaps, budget, direct,
    overruns: packs.filter(({ overrun }) => overrun).map(({ first }) => first),
    extra: {
      seconds: plan.total - direct.total, crawl: plan.crawl - direct.crawl, carried: plan.carried - direct.carried,
      energy: plan.energy - direct.energy, mountings: plan.mountings - direct.mountings,
    },
  };
}

/** Where the time and the robot energy go. */
export function decompose(plan, entered = ROBOT) {
  const robot = cleanRobot(entered), crawl = plan.crawl / robot.speed, dwell = plan.stops.length * robot.dwell;
  const energy = (seconds) => (seconds * robot.power) / 3600;
  return {
    crawl: { seconds: crawl, energy: energy(crawl) }, dwell: { seconds: dwell, energy: energy(dwell) },
    mount: { seconds: plan.mountings * robot.mounting, energy: 0 }, carry: { seconds: plan.carried / robot.carrying, energy: 0 },
  };
}

// ---------------------------------------------------------------- Order of the stops

/** Most stops on one asset, and most steps over all sets of assets, for which every order is compared. */
const EXACT_STOPS = 11;
const EXACT_STEPS = 8e6;

/** All shortest paths through the stops of one asset, for every first and last stop (Held–Karp). */
function shortestPaths(members, costOf) {
  const count = members.length, full = (1 << count) - 1;
  return members.map((_, start) => {
    const best = new Float64Array((full + 1) * count).fill(Infinity), from = new Int8Array(best.length).fill(-1);
    best[(1 << start) * count + start] = 0;
    for (let set = 1 << start; set <= full; set += 1) {
      for (let last = 0; last < count; last += 1) {
        const cost = best[set * count + last];
        if (cost === Infinity) continue;
        for (let next = 0; next < count; next += 1) {
          if (set & (1 << next)) continue;
          const at = (set | (1 << next)) * count + next, total = cost + costOf(members[last], members[next]);
          if (total < best[at] - SLACK) { best[at] = total; from[at] = last; }
        }
      }
    }
    const walk = (last) => {
      const path = [];
      for (let set = full, at = last; at >= 0;) {
        path.unshift(members[at]);
        const before = from[set * count + at];
        set &= ~(1 << at);
        at = before;
      }
      return path;
    };
    return { cost: (last) => best[full * count + last], walk };
  });
}

/** Cheapest order in which each asset is visited once, over every order of assets and of their stops. */
function exactOrder(groups, size, edge, end) {
  const inner = groups.map((members) => shortestPaths(members, edge)), full = (1 << groups.length) - 1;
  const best = new Float64Array((full + 1) * size).fill(Infinity), came = new Int16Array(best.length).fill(-1), entry = new Int16Array(best.length).fill(-1);
  const groupOf = [];
  groups.forEach((members, g) => members.forEach((stop) => { groupOf[stop] = g; }));
  for (let set = 0; set < full; set += 1) {
    for (let g = 0; g < groups.length; g += 1) {
      if (set & (1 << g)) continue;
      const target = (set | (1 << g)) * size;
      groups[g].forEach((first, a) => {
        let arrive = set ? Infinity : end(first), before = -1;
        for (let last = 0; set && last < size; last += 1) {
          const cost = best[set * size + last] + edge(last, first);
          if (cost < arrive - SLACK) { arrive = cost; before = last; }
        }
        groups[g].forEach((last, b) => {
          const total = arrive + inner[g][a].cost(b);
          if (total < best[target + last] - SLACK) { best[target + last] = total; came[target + last] = before; entry[target + last] = a; }
        });
      });
    }
  }
  let last = 0;
  for (let stop = 1; stop < size; stop += 1) if (best[full * size + stop] + end(stop) < best[full * size + last] + end(last) - SLACK) last = stop;
  const order = [];
  for (let set = full, stop = last; stop >= 0;) {
    const g = groupOf[stop], at = set * size + stop;
    order.unshift(...inner[g][entry[at]].walk(groups[g].indexOf(stop)));
    set &= ~(1 << g);
    stop = came[at];
  }
  return order;
}

/**
 * Moves and reverses runs of stops for as long as that lowers `costOf`, starting from `order`. Used for missions too large to
 * compare in full, and to find what can still be saved without crawling farther. A cost of Infinity forbids an order.
 */
function improvedOrder(start, costOf, groups) {
  let order = start, cost = costOf(order), improving = true;
  const consider = (next) => {
    const total = costOf(next);
    if (total < cost - 1e-6) [order, cost, improving] = [next, total, true];
  };
  // Every accepted move lowers the cost, so this ends; the limit only bounds the time on a slow phone.
  for (let round = 0; improving && round < 25; round += 1) {
    improving = false;
    for (let i = 0; i < order.length; i += 1) {
      for (let j = i; j < order.length; j += 1) {
        if (j > i) consider([...order.slice(0, i), ...order.slice(i, j + 1).reverse(), ...order.slice(j + 1)]);
        const rest = [...order.slice(0, i), ...order.slice(j + 1)], run = order.slice(i, j + 1);
        // Whole assets and short runs are worth moving; other lengths are reached by reversals.
        if (run.length > 3 && !groups.some((members) => members.length === run.length && members.includes(run[0]))) continue;
        for (let at = 0; at <= rest.length; at += 1) if (at !== i) consider([...rest.slice(0, at), ...run, ...rest.slice(at)]);
      }
    }
  }
  return order;
}

/** Figures that an accepted order may not raise, with the battery swaps and without them. */
const figuresOf = (plan) => [
  plan.total, plan.crawl, plan.carried, plan.mountings, plan.batteries, plan.direct.total, plan.direct.crawl, plan.direct.carried,
];
const MIN_SECONDS = 1;
const MIN_METRES = 0.05;

/**
 * Best order with each asset visited once. Mounting dominates the time, so the stops are grouped by asset; the path inside
 * each group and the order of the groups are solved together. The result is offered only when no figure gets worse: time,
 * crawl, carried distance, mountings or packs. Otherwise the original order comes back with `improved: false`.
 *
 * When the fastest grouping costs more elsewhere (crawling round to the far side of a tank instead of down and up again), only
 * the part of the gain that is free is taken, and the full one is returned in `faster` for the crew to choose knowingly.
 * `exact` is true when every grouped order was compared, swaps included, and none is faster.
 */
export function optimizeRoute(waypoints, assets, entered = ROBOT) {
  const robot = cleanRobot(entered), before = powerPlan(waypoints, assets, robot), { stops, skipped } = before, size = stops.length;
  const unchanged = { waypoints, before, after: before, saved: null, improved: false, exact: size < 2, faster: null };
  if (size < 2 || size > MAX_WAYPOINTS) return unchanged;

  const byAsset = new Map();
  stops.forEach(({ asset }, i) => byAsset.set(asset, [...(byAsset.get(asset) ?? []), i]));
  const groups = [...byAsset.values()];
  const exact = groups.every((members) => members.length <= EXACT_STOPS) && 2 ** groups.length * size ** 2 <= EXACT_STEPS;
  const crawls = new Float64Array(size * size), walks = new Float64Array(size * size);
  stops.forEach((from, i) => stops.forEach((to, j) => {
    const same = from.asset === to.asset;
    crawls[i * size + j] = same ? crawlDistance(from.asset, from.waypoint, to.waypoint) : climbOf(from) + climbOf(to);
    walks[i * size + j] = same ? 0 : Math.hypot(to.waypoint.x - from.waypoint.x, to.waypoint.y - from.waypoint.y);
  }));
  const end = (i) => climbOf(stops[i]) / robot.speed;
  const edge = (i, j) => crawls[i * size + j] / robot.speed + walks[i * size + j] / robot.carrying + (stops[i].asset === stops[j].asset ? 0 : robot.mounting);
  /** Seconds of an order, or Infinity when it mounts, crawls or is carried more than allowed. */
  const costWithin = (mountings, crawl = Infinity, carried = Infinity) => (order) => {
    let driven = climbOf(stops[order[0]]) + climbOf(stops[order.at(-1)]), walked = 0, mounted = 1;
    for (let k = 1; k < size; k += 1) {
      const at = order[k - 1] * size + order[k];
      driven += crawls[at];
      walked += walks[at];
      if (stops[order[k - 1]].asset !== stops[order[k]].asset) mounted += 1;
    }
    const allowed = mounted <= mountings && driven <= crawl + 1e-6 && walked <= carried + 1e-6;
    return allowed ? driven / robot.speed + walked / robot.carrying + mounted * robot.mounting : Infinity;
  };
  // Both directions cost the same without swaps. The one that starts nearer to the user's own first stop is tried first.
  const planned = (order) => [order, [...order].reverse()].sort((a, b) => a.indexOf(0) - b.indexOf(0)).map((indexes) => {
    const list = indexes.map((i) => stops[i].waypoint);
    return { waypoints: [...list, ...skipped], plan: powerPlan(list, assets, robot) };
  });
  const limits = figuresOf(before);
  const isAllowed = ({ plan }) => figuresOf(plan).every((value, i) => value <= limits[i] + 1e-6);
  const quickest = (options) => options.reduce((top, option) => (compare([option.plan.total, option.plan.crawl], [top.plan.total, top.plan.crawl]) < 0 ? option : top));

  const fastest = planned(exact ? exactOrder(groups, size, edge, end) : improvedOrder(groups.flat(), costWithin(groups.length), groups));
  const quick = quickest(fastest);
  let allowed = fastest.filter(isAllowed);
  // The comparison leaves out swaps inside an asset, and on a long line such a swap can even save time. It is a proof only
  // when one pack covers each asset in any order: the longest way on from every stop but one, and the highest climb twice.
  const coveredByOnePack = groups.every((members) => {
    const onward = members.map((i) => Math.max(...members.map((j) => crawls[i * size + j])));
    const metres = sumOf(onward, (value) => value) - Math.min(...onward) + 2 * Math.max(...members.map((i) => climbOf(stops[i])));
    return ((metres / robot.speed + members.length * robot.dwell) * robot.power) / 3600 <= before.budget;
  });
  const proven = exact && coveredByOnePack && (allowed.length > 0 || quick.plan.total >= before.total - MIN_SECONDS);
  if (!allowed.length && !proven) {
    const { crawl, carried, mountings } = before.direct;
    allowed = planned(improvedOrder([...stops.keys()], costWithin(mountings, crawl, carried), groups)).filter(isAllowed);
  }
  const top = allowed.length ? quickest(allowed) : null;
  const gains = (plan) => ({
    seconds: before.total - plan.total, crawl: before.crawl - plan.crawl, carried: before.carried - plan.carried,
    mountings: before.mountings - plan.mountings, energy: before.energy - plan.energy, batteries: before.batteries - plan.batteries,
  });
  const saved = top && gains(top.plan), improved = Boolean(saved) && (saved.seconds >= MIN_SECONDS || saved.crawl >= MIN_METRES);
  const after = improved ? top.plan : before;
  const offer = { waypoints: quick.waypoints, saved: gains(quick.plan) }, { crawl, carried, batteries } = offer.saved;
  const isTrade = crawl < -MIN_METRES || carried < -MIN_METRES || batteries < 0;
  const faster = quick.plan.total < after.total - 60 && !isAllowed(quick) && isTrade ? offer : null;
  return improved ? { waypoints: top.waypoints, before, after, saved, improved, exact: proven, faster } : { ...unchanged, exact: proven, faster };
}

// ---------------------------------------------------------------- Weather on two tracks

/**
 * Forecast of the mission on two separate tracks: inspection (dry grip for the crawler and its UT probe) and coating
 * (ISO 8502-4). `needed` is whole hours, with the spare time. `loaded` is false without a usable forecast, and then no
 * window is ever claimed.
 */
export function missionWeather({ plan, hours, now, limits: entered }) {
  const limits = cleanLimits(entered), seconds = plan.total * (1 + limits.buffer / 100), needed = Math.max(0, Math.ceil(seconds / 3600 - SLACK));
  const inspecting = (hour) => inspectionBlocker(hour, limits);
  const days = hours?.length ? dailyWindows(hours, now, inspecting) : [], coatingDays = hours?.length ? dailyWindows(hours, now) : [];
  const inspection = needed ? firstWindow(days, needed, inspecting) : null, coating = needed ? firstWindow(coatingDays, needed) : null;
  const first = inspection ? hours.filter(({ time }) => time >= inspection.from).slice(0, needed) : [];
  return {
    limits, seconds, needed, loaded: days.length > 0, hasWind: Boolean(hours?.some((hour) => "wind" in hour)), days, coatingDays, inspecting,
    inspection, coating, ambient: first.length ? Math.max(...first.map(({ temperature }) => temperature)) : null,
  };
}

// ---------------------------------------------------------------- Readiness

const DAY_HOURS = WORK_HOURS[1] - WORK_HOURS[0];
const numbers = (items) => items.map((order) => order + 1);
const tagsOf = (stops) => [...new Set(stops.map(({ asset }) => asset.tag))];

/**
 * Go, conditional or no-go, with every reason. A "stop" issue blocks the mission as planned and a "check" must be settled on
 * site. "Go" only means ready to ask for the work permit: steel temperature is never in the data, so it is always measured
 * on site.
 */
export function readinessOf({ plan, weather }) {
  const { limits } = weather, issues = [];
  const add = (code, severity, orders = [], values = {}) =>
    issues.push({ code, severity, stops: numbers(orders), tags: tagsOf(orders.map((order) => plan.stops[order])), ...values });
  const ordersWhere = (test) => plan.stops.flatMap((stop, order) => (test(stop) ? [order] : []));
  if (!plan.stops.length) return { level: "empty", issues: [], steelTemperature: "check-on-site" };

  const blocked = (code) => ordersWhere(({ asset, waypoint }) => crawlerBlocker(asset, waypoint.index) === code);
  for (const code of ["insulated", "cui"]) if (blocked(code).length) add(code, "stop", blocked(code));
  if (plan.overruns.length) add("overrun", "stop", plan.overruns);
  if (plan.stops.length > MAX_WAYPOINTS) add("tooMany", "stop");
  if (weather.needed > DAY_HOURS) add("tooLong", "stop");
  else if (!weather.loaded) add("noForecast", "check");
  else if (!weather.inspection) add("noWindow", "stop");

  const hot = ordersWhere(({ asset }) => asset.temperature >= limits.hot);
  if (hot.length) add("hot", "check", hot, { temperature: Math.max(...hot.map((order) => plan.stops[order].asset.temperature)) });
  if (weather.ambient !== null && weather.ambient >= limits.ambient) add("ambient", "check", [], { temperature: weather.ambient });
  const split = plan.swaps.filter((swap) => swap.split).map(({ before }) => before);
  if (split.length) add("split", "check", split);
  if (plan.skipped.length) add("unknown", "check", [], { count: plan.skipped.length });
  const level = issues.some(({ severity }) => severity === "stop") ? "nogo" : issues.length ? "conditional" : "go";
  return { level, issues, steelTemperature: "check-on-site" };
}

// ---------------------------------------------------------------- Presets from Decision & Risk

/**
 * Stops proposed from live data, never changing it: the `urgent` wave of the decision plan, or the critical spots that nobody
 * has measured yet. `blocked` holds what a crawler cannot reach as it stands, so it is shown to the crew and never dropped.
 */
export function missionPreset(source, { entries = [], assessments = [] }) {
  const spots = new Map();
  const add = (asset, index) => spots.set(`${asset.id}:${index}`, { asset, assetId: asset.id, index, source, blocker: crawlerBlocker(asset, index) });
  if (source === "urgent") {
    for (const { asset, governing, breaching = [], jobs = [] } of entries) {
      add(asset, governing.index);
      for (const { index } of breaching) add(asset, index);
      for (const { point } of jobs) if (point.status === "critical") add(asset, point.index);
    }
  } else {
    for (const { asset, points } of assessments) for (const point of points) if (point.status === "critical" && !isMeasured(asset, point)) add(asset, point.index);
  }
  const all = [...spots.values()];
  return { ready: all.filter(({ blocker }) => !blocker), blocked: all.filter(({ blocker }) => blocker) };
}

// ---------------------------------------------------------------- Profile for drawing

/** Height and battery left along the driven metres. Each visit is one stay on an asset, from mounting to taking the robot off. */
export function missionProfile(plan, entered = ROBOT) {
  const robot = cleanRobot(entered), perMetre = robot.power / 3600 / robot.speed, perStop = (robot.power * robot.dwell) / 3600;
  let used = 0;
  return plan.visits.map(({ asset, swap, split, stops, path }) => {
    if (swap) used = 0;
    const left = () => Math.max(0, 1 - used / plan.budget), points = [];
    path.forEach(({ metres, z, stop }, i) => {
      used += i ? (metres - path[i - 1].metres) * perMetre : 0;
      points.push({ metres, z, stop, left: left() });
      if (stop === null) return;
      used += perStop;
      points.push({ metres, z, stop: null, left: left() });
    });
    return { asset, swap, split, stops, from: path[0].metres, to: path.at(-1).metres, points };
  });
}

// ---------------------------------------------------------------- Crew brief and file

const ltr = (text) => `\u2066${text}\u2069`;
const rounded = (value, digits = 1) => Number(value.toFixed(digits));
export const slotText = (window) => (window ? `${formatDay(window.from.slice(0, 10))} ${ltr(`${window.from.slice(11)}\u2060–\u2060${window.to.slice(11)}`)}` : t("forecast.none"));
/** One readiness issue as a sentence. */
export const issueText = ({ code, tags, stops, temperature, count }, limits) => t(`ready.${code}`, {
  tags: ltr(tags.join(", ")), stops: ltr(stops.join(", ")), temperature: formatNumber(temperature ?? 0), count, max: MAX_WAYPOINTS, limit: code === "ambient" ? limits.ambient : limits.hot, hours: DAY_HOURS,
});
export const swapText = (plan, { before, asset, split }) => t(split ? "swap.split" : "swap.between", { tag: ltr(asset.tag), n: before + 1, before });
export const stopText = ({ waypoint, asset }) => t(asset.kind === "tank" ? "crew.stopTank" : "crew.stopPipe", {
  tag: ltr(asset.tag), point: pointName(asset, waypoint.index), height: formatNumber(waypoint.z, 1),
  bearing: asset.kind === "tank" && formatNumber(compass(waypoint.azimuth)), chainage: asset.kind === "pipe" && formatNumber(waypoint.chainage, 1),
});

/** Plain text for the crew, in the language asked for whatever the interface is showing. */
export function crewBrief({ plan, readiness, weather, aside = [], site, date, robot: entered = ROBOT, language }) {
  const robot = cleanRobot(entered), shown = getLanguage();
  setLanguage(language);
  try {
    const bullet = (text) => `• ${text}`, section = (key, lines) => (lines.length ? ["", t(key), ...lines] : []);
    const swapAt = new Map(plan.swaps.map((swap) => [swap.before, swap]));
    const { issues } = readiness, named = issues.map((issue) => bullet(issueText(issue, weather.limits)));
    const reached = weather.loaded ? slotText(weather.inspection) : t("crew.noForecast");
    return [
      t("crew.title"), `${site[language]} • ${formatDate(date)}`, "",
      `${t("crew.verdict")}: ${t(`ready.level.${readiness.level}`)}`,
      `${t("crew.window")}: ${reached}`,
      `${t("crew.duration")}: ${formatDuration(plan.total)} (${t("crew.withBuffer", { percent: weather.limits.buffer, duration: formatDuration(weather.seconds) })})`,
      `${t("crew.packs")}: ${t("crew.packsValue", { count: plan.batteries, pack: formatNumber(robot.pack), usable: formatNumber(plan.budget), energy: formatNumber(plan.energy, 1) })}`,
      `${t("crew.path")}: ${t("crew.pathValue", { crawl: formatNumber(plan.crawl, 1), carried: formatNumber(plan.carried), mountings: plan.mountings })}`,
      ...section("crew.blockers", named),
      ...section("crew.order", plan.stops.flatMap((stop, order) => [...(swapAt.has(order) ? [`⇄ ${swapText(plan, swapAt.get(order))}`] : []), `${order + 1}. ${stopText(stop)}`])),
      ...section("crew.aside", aside.map(({ asset, index, blocker }) => bullet(`${ltr(asset.tag)} ${pointName(asset, index)}: ${t(`blocker.${blocker}`)}`))),
      ...section("crew.safety", [
        t("crew.steel"), t("crew.dry"), ...(weather.hasWind ? [] : [t("crew.wind")]), ...(plan.stops.some(({ asset }) => asset.kind === "pipe") ? [t("crew.access")] : []), t("crew.ground"), t("crew.permit"),
      ].map(bullet)),
    ].join("\n");
  } finally { setLanguage(shown); }
}

/** Fields added to the mission file. */
export function missionExtras({ plan, readiness, weather, aside = [], robot }) {
  const parts = decompose(plan, robot), { limits } = weather;
  return {
    readiness: {
      verdict: readiness.level, steel_temperature: readiness.steelTemperature,
      issues: readiness.issues.map(({ code, severity, stops, tags, temperature }) => ({ code, severity, waypoints: stops, assets: tags, ...(temperature !== undefined && { temperature_c: temperature }) })),
      reference_limits: { spare_time_percent: limits.buffer, hot_steel_c: limits.hot, ambient_c: limits.ambient, dry_grip_dew_margin_c: limits.margin, wind_km_h: weather.hasWind ? limits.wind : null },
      limits_note: "Typical planning values edited by the user. They are not the crawler maker's specification.",
    },
    ground_swaps: plan.swaps.map(({ before, asset, split }) => ({ before_sequence: before + 1, asset_id: asset.tag, location: "ground", splits_asset: split })),
    excluded_waypoints: aside.map(({ asset, index, blocker }) => ({ asset_id: asset.tag, course_number: index + 1, blocker })),
    inspection_window: weather.inspection,
    coating_window: weather.coating,
    summary: {
      readiness: readiness.level, usable_battery_wh: rounded(plan.budget), ground_swaps: plan.swaps.length,
      last_waypoint_path_m: rounded(plan.stops.at(-1)?.driven ?? 0), ground_return_m: rounded(plan.crawl - (plan.stops.at(-1)?.driven ?? 0)),
      time_with_spare_s: Math.round(weather.seconds), crawl_energy_wh: rounded(parts.crawl.energy), dwell_energy_wh: rounded(parts.dwell.energy),
    },
  };
}
