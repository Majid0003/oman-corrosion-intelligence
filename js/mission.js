// Inspection-robot missions: waypoints on shells and pipes, the route between them, its time and its batteries. Pure calculations.
import { toLngLat } from "./plant.js";

/** A magnetic crawler with a 7S lithium-ion pack. Typical values, shown to the user and written in the mission file. */
export const ROBOT = { speed: 0.15, dwell: 60, power: 110, pack: 259, usable: 0.8, mounting: 600, carrying: 1 };
export const MAX_WAYPOINTS = 60;
/** What the crew may enter for its own crawler. Zero is allowed only where the lower limit is zero. */
export const ROBOT_RANGES = {
  speed: [0.005, 5], dwell: [0, 3600], power: [0, 5000], pack: [1, 20_000], usable: [0.05, 1], mounting: [0, 14_400], carrying: [0.05, 10],
};
/** Metres between the shell and the crew's path when it carries the robot round a tank. */
const WALK_CLEARANCE = 1.5;
const WALK_STEP = 12;

/** Value inside its range, or the reference one when it is missing, negative, or zero where zero makes no sense. */
const within = (value, [low, high], fallback) =>
  (Number.isFinite(value) && (value > 0 || (value === 0 && low === 0)) ? Math.min(high, Math.max(low, value)) : fallback);

/** A robot whose numbers can always be divided by. */
export const cleanRobot = (robot) =>
  Object.fromEntries(Object.entries(ROBOT).map(([name, value]) => [name, within(robot?.[name], ROBOT_RANGES[name], value)]));

const RADIANS = Math.PI / 180;
/** Smallest signed turn between two directions, in degrees. */
export const turn = (from, to) => ((((to - from) % 360) + 540) % 360) - 180;

/** Metres along a pipe from its first point to `share` of leg `index`. */
function chainage(asset, index, share) {
  const leg = (i) => Math.hypot(asset.path[i + 1][0] - asset.path[i][0], asset.path[i + 1][1] - asset.path[i][1]);
  let metres = share * leg(index);
  for (let i = 0; i < index; i += 1) metres += leg(i);
  return metres;
}

/**
 * A point on the steel: on a shell course at `azimuth` (degrees counter-clockwise from east) and `height`, or on top of a
 * pipe at `share` of a leg. Without a click position it falls on the usual inspection side, half-way up the course.
 * Null for an asset or a course that does not exist.
 */
export function createWaypoint(asset, index, spot = {}) {
  if (!asset || !Number.isInteger(index) || index < 0 || index >= (asset.kind === "tank" ? asset.points?.length : asset.path?.length - 1)) return null;
  if (asset.kind === "tank") {
    const azimuth = (((spot.azimuth ?? asset.azimuth) % 360) + 360) % 360;
    const low = index * asset.courseHeight;
    const z = Math.min(low + asset.courseHeight, Math.max(low, spot.height ?? low + asset.courseHeight / 2));
    const radius = asset.diameter / 2;
    return { assetId: asset.id, index, azimuth, x: asset.at[0] + radius * Math.cos(azimuth * RADIANS), y: asset.at[1] + radius * Math.sin(azimuth * RADIANS), z };
  }
  const share = Math.min(1, Math.max(0, spot.share ?? 0.5));
  const [start, end] = [asset.path[index], asset.path[index + 1]];
  return {
    assetId: asset.id, index, share, chainage: chainage(asset, index, share),
    x: start[0] + (end[0] - start[0]) * share, y: start[1] + (end[1] - start[1]) * share, z: asset.elevation + asset.outsideDiameter / 1000,
  };
}

const isClosed = ({ path }) => path[0][0] === path.at(-1)[0] && path[0][1] === path.at(-1)[1];

/** True when the short way between two points of a closed pipe loop passes its first point. */
function crossesStart(asset, from, to) {
  if (!isClosed(asset)) return false;
  return Math.abs(to.chainage - from.chainage) > chainage(asset, asset.path.length - 2, 1) / 2;
}

/** Metres the robot drives between two points of one asset: a helix on a shell, or along the pipe. */
export function crawlDistance(asset, from, to) {
  if (asset.kind === "tank") return Math.hypot((asset.diameter / 2) * turn(from.azimuth, to.azimuth) * RADIANS, to.z - from.z);
  const metres = Math.abs(to.chainage - from.chainage);
  return crossesStart(asset, from, to) ? chainage(asset, asset.path.length - 2, 1) - metres : metres;
}

/** The pipe's plan line between two waypoints, bends included, for drawing the route. */
export function pipeLine(asset, from, to) {
  const [first, last] = from.chainage <= to.chainage ? [from, to] : [to, from];
  const bends = asset.path.map((at, i) => ({ at, metres: i ? chainage(asset, i - 1, 1) : 0 }));
  const between = (low, high) => bends.filter(({ metres }) => metres > low && metres < high).map(({ at }) => at);
  const [a, b] = [[first.x, first.y], [last.x, last.y]];
  if (!crossesStart(asset, from, to)) return [a, ...between(first.chainage, last.chainage), b];
  return [b, ...between(last.chainage, Infinity), ...between(-1, first.chainage), a];
}

const isUsable = (waypoint, asset) => Boolean(asset) && [waypoint.x, waypoint.y, waypoint.z, asset.kind === "tank" ? waypoint.azimuth : waypoint.chainage].every(Number.isFinite);

/** The crew's way round a tank between two bearings, as short straight pieces. */
function walkRound(asset, from, to) {
  const turned = turn(from.azimuth, to.azimuth), radius = asset.diameter / 2 + WALK_CLEARANCE;
  const metres = Math.abs(turned) * RADIANS * radius, steps = Math.ceil(metres / WALK_STEP);
  const at = (step) => {
    const azimuth = (from.azimuth + (turned * step) / steps) * RADIANS;
    return { x: asset.at[0] + radius * Math.cos(azimuth), y: asset.at[1] + radius * Math.sin(azimuth) };
  };
  return Array.from({ length: steps }, (_, step) => ({ type: "carry", from: at(step), to: at(step + 1), metres: metres / steps }));
}

/**
 * Route in the given order. On a tank the robot climbs from the ground to its first point and drives back down after its
 * last one. Between assets it is carried on foot, which takes time but no robot battery.
 *
 * `breaks` holds the stops (by index) before which the battery is swapped. The crew does that on the ground, so a break
 * inside one asset costs a descent, a walk, a mounting and a new climb. `visits` lists each time the robot is on an asset,
 * with its path as `{ metres, z, stop }`. Waypoints without an asset or a position are left out and returned in `skipped`.
 */
export function planMission(waypoints, assets, robot = ROBOT, breaks = new Set()) {
  const { speed, dwell, power, pack, usable, mounting, carrying } = cleanRobot(robot);
  const segments = [], stops = [], visits = [], skipped = [];
  let crawl = 0, carried = 0, seconds = 0, mountings = 0, previous = null;
  const assetOf = ({ assetId }) => assets.find((asset) => asset.id === assetId);
  const drive = (asset, from, to, stop = null) => {
    const metres = crawlDistance(asset, from, to);
    crawl += metres;
    seconds += metres / speed;
    segments.push({ type: "crawl", asset, from, to, metres });
    visits.at(-1).path.push({ metres: crawl, z: to.z, stop });
  };
  const leave = () => {
    const asset = assetOf(previous);
    if (asset.kind === "tank") drive(asset, previous, { ...previous, z: 0 });
  };
  const carry = (pieces) => {
    for (const piece of pieces) {
      carried += piece.metres;
      seconds += piece.metres / carrying;
      segments.push(piece);
    }
  };
  for (const waypoint of waypoints) {
    const asset = waypoint && assetOf(waypoint);
    if (!waypoint || !isUsable(waypoint, asset)) { skipped.push(waypoint); continue; }
    const order = stops.length, same = previous?.assetId === waypoint.assetId, swap = order > 0 && breaks.has(order);
    if (!same || swap) {
      if (previous) {
        leave();
        carry(same && asset.kind === "tank" ? walkRound(asset, previous, waypoint)
          : [{ type: "carry", from: previous, to: waypoint, metres: Math.hypot(waypoint.x - previous.x, waypoint.y - previous.y) }]);
      }
      mountings += 1;
      seconds += mounting;
      const isTank = asset.kind === "tank";
      visits.push({ asset, swap, split: same, stops: [], path: [{ metres: crawl, z: isTank ? 0 : waypoint.z, stop: isTank ? null : order }] });
      if (isTank) drive(asset, { ...waypoint, z: 0 }, waypoint, order);
    } else drive(asset, previous, waypoint, order);
    visits.at(-1).stops.push(order);
    stops.push({ waypoint, asset, driven: crawl, arrival: seconds });
    seconds += dwell;
    previous = waypoint;
  }
  if (previous) leave();
  const scan = crawl / speed + stops.length * dwell;
  const energy = (scan / 3600) * power;
  return {
    segments, stops, crawl, carried, mountings, scan, total: seconds, energy, batteries: Math.max(0, Math.ceil(energy / (pack * usable) - 1e-9)), visits, skipped,
  };
}

/** Compass bearing (clockwise from north) of an azimuth measured counter-clockwise from east. */
export const compass = (azimuth) => ((90 - azimuth) % 360 + 360) % 360;

const round = (value, digits) => Number(value.toFixed(digits));

/** Why a magnetic crawler cannot work on a spot as it stands: cladding, or moisture reported under it. Null when the steel is bare. */
export function crawlerBlocker(asset, index) {
  if (asset.insulated) return "insulated";
  return asset.points?.[index]?.readings?.at(-1)?.cui ? "cui" : null;
}

const BLOCKER_NOTES = {
  insulated: "Magnetic crawler cannot adhere to insulation cladding. Remove the cladding at the spot or use another NDT method.",
  cui: "Corrosion under insulation was reported. Open the spot and inspect the steel, or use another NDT method, before a crawler is used.",
};

/**
 * Mission file. `readingOf(assetId, index)` gives the assessed point, so the crew has the last thickness at hand.
 * `extras` adds fields at the top level and in `summary`; it can never replace one of the format's own.
 */
export function missionFile({ plan, readingOf, site, createdAt, notice, weather, robot: entered = ROBOT, extras = {} }) {
  const robot = cleanRobot(entered), blockers = plan.stops.flatMap(({ waypoint, asset }, order) => {
    const code = crawlerBlocker(asset, waypoint.index);
    return code ? [{ sequence: order + 1, asset_id: asset.tag, course_number: waypoint.index + 1, code, standard: "API 583", required_action: BLOCKER_NOTES[code] }] : [];
  });
  return JSON.stringify({
    ...extras,
    format: "rasd-robot-mission/1", created_at: createdAt, notice, site,
    frame: { horizontal: "WGS84", height: "metres above grade", bearing: "degrees clockwise from north" },
    robot: {
      speed_m_s: robot.speed, dwell_s: robot.dwell, power_w: robot.power, battery_wh: robot.pack, usable_battery_share: robot.usable,
      mounting_s: robot.mounting, carrying_speed_m_s: robot.carrying,
    },
    summary: {
      ...extras.summary, blocked_waypoints: blockers.length,
      waypoints: plan.stops.length, path_length_m: round(plan.crawl, 1), carried_m: round(plan.carried, 1), mountings: plan.mountings,
      scan_time_s: Math.round(plan.scan), total_time_s: Math.round(plan.total), energy_wh: round(plan.energy, 1), batteries: plan.batteries,
    },
    waypoints: plan.stops.map(({ waypoint, asset, driven, arrival }, order) => {
      const [longitude, latitude] = toLngLat([waypoint.x, waypoint.y]), point = readingOf?.(asset.id, waypoint.index);
      const blocker = crawlerBlocker(asset, waypoint.index);
      return {
        sequence: order + 1, asset_id: asset.tag, course_number: waypoint.index + 1,
        ...(asset.kind === "tank" ? { bearing_deg: round(compass(waypoint.azimuth), 1) } : { chainage_m: round(waypoint.chainage, 1) }),
        latitude: round(latitude, 7), longitude: round(longitude, 7), height_m: round(waypoint.z, 2),
        path_from_start_m: round(driven, 1), arrival_s: Math.round(arrival),
        last_thickness_mm: point?.reading?.thickness ?? null, minimum_mm: Number.isFinite(point?.minimum) ? round(point.minimum, 2) : null, insulated: asset.insulated,
        crawler_ready: blocker === null, blocker,
      };
    }),
    blockers,
    weather,
  }, null, 2);
}
