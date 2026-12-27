// Inspection-robot missions: waypoints on shells and pipes, the route between them, its time and its batteries. Pure calculations.
import { toLngLat } from "./plant.js";

/** A magnetic crawler with a 7S lithium-ion pack. Typical values, shown to the user and written in the mission file. */
export const ROBOT = { speed: 0.15, dwell: 60, power: 110, pack: 259, usable: 0.8, mounting: 600, carrying: 1 };
export const MAX_WAYPOINTS = 60;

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
 */
export function createWaypoint(asset, index, spot = {}) {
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

/**
 * Route in the given order. On a tank the robot climbs from the ground to its first point and drives back down after its
 * last one. Between assets it is carried on foot, which takes time but no robot battery.
 */
export function planMission(waypoints, assets, robot = ROBOT) {
  const segments = [], stops = [];
  let crawl = 0, carried = 0, seconds = 0, mountings = 0, previous = null;
  const assetOf = ({ assetId }) => assets.find((asset) => asset.id === assetId);
  const drive = (asset, from, to) => {
    const metres = crawlDistance(asset, from, to);
    crawl += metres;
    seconds += metres / robot.speed;
    segments.push({ type: "crawl", asset, from, to, metres });
  };
  const leave = () => {
    const asset = assetOf(previous);
    if (asset.kind === "tank") drive(asset, previous, { ...previous, z: 0 });
  };
  for (const waypoint of waypoints) {
    const asset = assetOf(waypoint);
    if (previous?.assetId !== waypoint.assetId) {
      if (previous) {
        leave();
        const metres = Math.hypot(waypoint.x - previous.x, waypoint.y - previous.y);
        carried += metres;
        seconds += metres / robot.carrying;
        segments.push({ type: "carry", from: previous, to: waypoint, metres });
      }
      mountings += 1;
      seconds += robot.mounting;
      if (asset.kind === "tank") drive(asset, { ...waypoint, z: 0 }, waypoint);
    } else drive(asset, previous, waypoint);
    stops.push({ waypoint, asset, driven: crawl, arrival: seconds });
    seconds += robot.dwell;
    previous = waypoint;
  }
  if (previous) leave();
  const scan = crawl / robot.speed + waypoints.length * robot.dwell;
  const energy = (scan / 3600) * robot.power;
  return { segments, stops, crawl, carried, mountings, scan, total: seconds, energy, batteries: Math.max(0, Math.ceil(energy / (robot.pack * robot.usable) - 1e-9)) };
}

/** Compass bearing (clockwise from north) of an azimuth measured counter-clockwise from east. */
export const compass = (azimuth) => ((90 - azimuth) % 360 + 360) % 360;

const round = (value, digits) => Number(value.toFixed(digits));

/** Mission file. `readingOf(assetId, index)` gives the assessed point, so the crew has the last thickness at hand. */
export function missionFile({ plan, readingOf, site, createdAt, notice, weather, robot = ROBOT }) {
  return JSON.stringify({
    format: "rasd-robot-mission/1", created_at: createdAt, notice, site,
    frame: { horizontal: "WGS84", height: "metres above grade", bearing: "degrees clockwise from north" },
    robot: {
      speed_m_s: robot.speed, dwell_s: robot.dwell, power_w: robot.power, battery_wh: robot.pack, usable_battery_share: robot.usable,
      mounting_s: robot.mounting, carrying_speed_m_s: robot.carrying,
    },
    summary: {
      waypoints: plan.stops.length, path_length_m: round(plan.crawl, 1), carried_m: round(plan.carried, 1), mountings: plan.mountings,
      scan_time_s: Math.round(plan.scan), total_time_s: Math.round(plan.total), energy_wh: round(plan.energy, 1), batteries: plan.batteries,
    },
    waypoints: plan.stops.map(({ waypoint, asset, driven, arrival }, order) => {
      const [longitude, latitude] = toLngLat([waypoint.x, waypoint.y]), point = readingOf(asset.id, waypoint.index);
      return {
        sequence: order + 1, asset_id: asset.tag, course_number: waypoint.index + 1,
        ...(asset.kind === "tank" ? { bearing_deg: round(compass(waypoint.azimuth), 1) } : { chainage_m: round(waypoint.chainage, 1) }),
        latitude: round(latitude, 7), longitude: round(longitude, 7), height_m: round(waypoint.z, 2),
        path_from_start_m: round(driven, 1), arrival_s: Math.round(arrival),
        last_thickness_mm: point.reading.thickness, minimum_mm: round(point.minimum, 2), insulated: asset.insulated,
      };
    }),
    weather,
  }, null, 2);
}
