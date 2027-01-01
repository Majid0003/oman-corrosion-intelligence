// MapLibre digital twin: base maps, plant geometry, labels, and camera. Uses the global `maplibregl` from the CDN.
// The cinematic terminal is a WebGL 2 custom layer that shares the map's camera and depth buffer. All of its geometry,
// lighting, and textures are made at run time. The simple extrusions remain for picking and as the fallback model.
import { COLORS } from "./engineering.js";
import { pipeLine, turn } from "./mission.js";
import { BUILDINGS, BUNDS, HOME_REGION, PLANT_PAD, REGIONS, toLngLat } from "./plant.js";

const PITCH = 60, FOCUS_PITCH = 66, MAX_PITCH = 82, MAX_ZOOM = 20.5, FIELD_OF_VIEW = 48;
// The opening view looks over the tanks to the Sea of Oman, low enough to keep the horizon in the picture.
const HOME = { wide: { bearing: 26, width: 520, pitch: 74 }, tall: { bearing: 44, width: 430, pitch: 73 } };
/** Lowest camera altitude near the plant, in metres: above every roof and rail. */
const CAMERA_CLEARANCE = 30;
const IDLE_FRAME_MS = 1000 / 30, MOVING_FRAME_MS = 1000 / 60;
const ORBIT_DEGREES_PER_SECOND = 2.4;
const REGION_ZOOM = 13.6;
const OMAN_BOUNDS = [[51.8, 16.2], [60.2, 26.6]];
const LABEL_MIN_ZOOM = 14.6;
const PIPE_LABEL_MIN_ZOOM = 16.2;
const PHOTO_MIN_ZOOM = 16;
/** Degrees between the photo and the moisture mark of a tank, so neither hides the other. */
const PHOTO_TURN = 38;
const METRES_PER_PIXEL_Z0 = 78271.517;
const PIPE_EXAGGERATION = 2.6;
const PULSE_MS = 7000;
const PULSE_FRAME_MS = 33;
const RADAR_COLOR = "#7df0dc";
const ROUTE_COLOR = "#38bdf8", CARRY_COLOR = "#dbeafe";
/** Length of one drawn piece of the robot's helix around a shell, in metres. */
const ROUTE_STEP = 1.5;
const CLICKABLE = ["pipes-3d", "shell-courses-3d", "cui-patches-3d", "photo-plates-3d"];

const SKY = {
  "sky-color": "#060d1c", "horizon-color": "#274055", "fog-color": "#0b1622",
  "sky-horizon-blend": 0.7, "horizon-fog-blend": 0.8, "fog-ground-blend": 0.75,
};
const rasterStyle = (source, paint) => ({
  version: 8,
  sky: SKY,
  light: { anchor: "map", position: [1.4, 205, 38], color: "#fff4e4", intensity: 0.42 },
  sources: { basemap: { type: "raster", tileSize: 256, ...source } },
  layers: [
    { id: "backdrop", type: "background", paint: { "background-color": "#08131c" } },
    { id: "basemap", type: "raster", source: "basemap", paint },
  ],
});
// Inline styles: the plant is still drawn when a tile provider is unreachable.
const STYLES = {
  dark: rasterStyle({
    tiles: ["a", "b", "c", "d"].map((host) => `https://${host}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png`),
    maxzoom: 20,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors © <a href="https://carto.com/attributions">CARTO</a>',
  }, { "raster-brightness-min": 0.04, "raster-contrast": 0.08 }),
  satellite: rasterStyle({
    tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
    maxzoom: 18,
    attribution: "Imagery © Esri, Maxar, Earthstar Geographics",
  }, { "raster-brightness-max": 0.82, "raster-saturation": -0.15 }),
};

const HEAT_STOPS = [[0, [38, 166, 154]], [0.35, [132, 204, 22]], [0.6, [250, 204, 21]], [0.8, [249, 115, 22]], [1, [220, 38, 38]]];

/** Colour of the consumed share of the corrosion allowance, from 0 (as built) to 1 (at T-min). */
export function wallLossColor(share) {
  const value = Math.min(1, Math.max(0, share));
  const upper = Math.max(1, HEAT_STOPS.findIndex(([stop]) => stop >= value));
  const [from, a] = HEAT_STOPS[upper - 1];
  const [to, b] = HEAT_STOPS[upper];
  return `rgb(${a.map((channel, i) => Math.round(channel + ((b[i] - channel) * (value - from)) / (to - from))).join(",")})`;
}
export const HEAT_GRADIENT = `linear-gradient(90deg, ${HEAT_STOPS.map(([stop, rgb]) => `rgb(${rgb}) ${stop * 100}%`).join(", ")})`;

const polygon = (rings, properties) => ({
  type: "Feature", properties, geometry: { type: "Polygon", coordinates: rings.map((ring) => ring.map(toLngLat)) },
});
const collection = (features) => ({ type: "FeatureCollection", features });
const box = ([west, south, east, north]) => [[west, south], [east, south], [east, north], [west, north], [west, south]];
const inset = ([west, south, east, north], by) => [west + by, south + by, east - by, north - by];
const onCircle = ([x, y], radius, degrees) => {
  const angle = (degrees * Math.PI) / 180;
  return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
};
const circle = (center, radius, steps = 56) =>
  Array.from({ length: steps + 1 }, (_, i) => onCircle(center, radius, (i / steps) * 360));

/** Part of a ring around a tank, centred on `azimuth` (degrees counter-clockwise from east). */
function sector(center, inner, outer, azimuth, halfWidth) {
  const steps = 8;
  const arc = (radius, direction) => Array.from({ length: steps + 1 }, (_, i) =>
    onCircle(center, radius, azimuth + direction * halfWidth * (1 - (2 * i) / steps)));
  const ring = [...arc(outer, -1), ...arc(inner, 1)];
  return [...ring, ring[0]];
}

function strip([x1, y1], [x2, y2], width) {
  const length = Math.hypot(x2 - x1, y2 - y1);
  const dx = ((x2 - x1) / length) * (width / 2), dy = ((y2 - y1) / length) * (width / 2);
  const ring = [[x1 - dx - dy, y1 - dy + dx], [x2 + dx - dy, y2 + dy + dx], [x2 + dx + dy, y2 + dy - dx], [x1 - dx + dy, y1 - dy - dx]];
  return [...ring, ring[0]];
}

function groundFeatures() {
  return [
    polygon([box(PLANT_PAD)], { color: "#12222d" }),
    ...BUNDS.map((bund) => polygon([box(bund)], { color: "#1b2f3b" })),
  ];
}

/** Everything that does not change with an inspection: bund walls, roofs, stairs, pipe supports, buildings. */
function structureFeatures(assets) {
  const solid = (rings, base, height, color) => polygon(rings, { base, height, color });
  const features = BUNDS.map((bund) => solid([box(bund), box(inset(bund, 1.1)).reverse()], 0, 2.4, "#a58d6b"));
  for (const { box: footprint, height } of BUILDINGS) {
    features.push(solid([box(footprint)], 0, height, "#5b7484"), solid([box(inset(footprint, 1))], height, height + 0.5, "#7b95a5"));
  }
  for (const asset of assets) {
    if (asset.kind === "tank") {
      const radius = asset.diameter / 2;
      features.push(solid([circle(asset.at, radius + 1.2)], 0, 0.5, "#6c7a83"));
      asset.points.forEach((_, index) => {
        const top = (index + 1) * asset.courseHeight;
        features.push(solid([circle(asset.at, radius + 0.1)], top - 0.1, top + 0.1, "#17252e"));
      });
      features.push(solid([circle(asset.at, radius + 0.45)], asset.height - 0.5, asset.height - 0.15, "#8fa4b1"));
      for (let step = 0; step < 4; step += 1) {
        features.push(solid([circle(asset.at, radius * (1 - step * 0.24))], asset.height + 0.1 + step * 0.45, asset.height + 0.1 + (step + 1) * 0.45, step % 2 ? "#a9bcc7" : "#98adb9"));
      }
      const treads = Math.round(asset.height / 0.7);
      for (let tread = 0; tread < treads; tread += 1) {
        const level = (tread / treads) * asset.height;
        const degrees = asset.azimuth + 40 + (tread * 1.5 * 180) / (Math.PI * radius);
        features.push(solid([sector(asset.at, radius + 0.15, radius + 1.3, degrees, 50 / radius)], level, level + 0.35, "#c3d0d8"));
      }
    } else {
      asset.path.slice(1).forEach((end, index) => {
        const start = asset.path[index];
        const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
        const count = Math.max(1, Math.round(length / 22));
        for (let i = 0; i <= count; i += 1) {
          const at = [0, 1].map((axis) => start[axis] + ((end[axis] - start[axis]) * i) / count);
          features.push(solid([box([at[0] - 0.5, at[1] - 0.5, at[0] + 0.5, at[1] + 0.5])], 0, asset.elevation, "#4a606e"));
        }
      });
    }
  }
  return features;
}

const pipeWidth = (asset) => (asset.outsideDiameter / 1000) * PIPE_EXAGGERATION;

function assetFeatures(assessments, colorMode) {
  const courses = [], pipes = [], patches = [];
  for (const { asset, points } of assessments) {
    for (const point of points) {
      const { index, reading } = point;
      const color = colorMode === "loss"
        ? wallLossColor((point.nominal - reading.thickness) / (point.nominal - point.minimum))
        : COLORS[point.status];
      const properties = { assetId: asset.id, point: index, color };
      if (asset.kind === "tank") {
        const base = index * asset.courseHeight, radius = asset.diameter / 2;
        courses.push(polygon([circle(asset.at, radius)], { ...properties, base, height: base + asset.courseHeight }));
        if (reading.cui) {
          for (const [halfWidth, margin, depth, tint] of [[17, 0.15, 0.35, "#7f1d1d"], [11, 0.45, 0.6, "#f43f5e"], [5, 0.8, 0.85, "#fde68a"]]) {
            patches.push(polygon([sector(asset.at, radius + 0.1, radius + depth, asset.azimuth, halfWidth)],
              { ...properties, color: tint, base: base + margin, height: base + asset.courseHeight - margin }));
          }
        }
      } else {
        const [start, end] = [asset.path[index], asset.path[index + 1]];
        const width = pipeWidth(asset);
        // Three stacked strips approximate a round section.
        for (const [share, from, to] of [[0.6, 0, 0.22], [1, 0.22, 0.78], [0.6, 0.78, 1]]) {
          pipes.push(polygon([strip(start, end, width * share)], { ...properties, base: asset.elevation + width * from, height: asset.elevation + width * to }));
        }
        if (reading.cui) {
          const at = (share) => [0, 1].map((axis) => start[axis] + (end[axis] - start[axis]) * share);
          patches.push(polygon([strip(at(0.42), at(0.58), width * 1.35)], { ...properties, color: "#f43f5e", base: asset.elevation - 0.15, height: asset.elevation + width * 1.12 }));
        }
      }
    }
  }
  return { courses: collection(courses), pipes: collection(pipes), patches: collection(patches) };
}

const SELECTION = { color: "#7df0dc", base: 0.1, height: 0.3 };
function selectionFeatures(asset) {
  if (!asset) return collection([]);
  if (asset.kind === "tank") {
    const radius = asset.diameter / 2;
    return collection([polygon([circle(asset.at, radius + 11.2), circle(asset.at, radius + 10.2).reverse()], SELECTION)]);
  }
  return collection(asset.path.slice(1).map((end, i) => polygon([strip(asset.path[i], end, pipeWidth(asset) + 5)], SELECTION)));
}

function centreOf(asset) {
  if (asset.kind === "tank") return asset.at;
  const xs = asset.path.map(([x]) => x), ys = asset.path.map(([, y]) => y);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

/** Anchor above a tank roof, or at the middle of a pipe's longest leg. */
function labelAnchor(asset) {
  if (asset.kind === "tank") return { at: asset.at, altitude: asset.height + 5 };
  const legs = asset.path.slice(1).map((end, i) => ({ start: asset.path[i], end }));
  const size = ({ start, end }) => Math.hypot(end[0] - start[0], end[1] - start[1]);
  const { start, end } = legs.reduce((longest, leg) => (size(leg) > size(longest) ? leg : longest));
  return { at: [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2], altitude: asset.elevation + 4, minZoom: PIPE_LABEL_MIN_ZOOM };
}

function cuiAnchor(asset, index) {
  if (asset.kind === "tank") return { at: onCircle(asset.at, asset.diameter / 2 + 1, asset.azimuth), altitude: (index + 0.5) * asset.courseHeight };
  const [start, end] = [asset.path[index], asset.path[index + 1]];
  return { at: [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2], altitude: asset.elevation + 1, drop: 16 };
}

/** Where the photo of a point hangs: beside the moisture mark on a tank, further along the leg on a pipe. */
function photoAnchor(asset, index) {
  if (asset.kind === "tank") {
    return { at: onCircle(asset.at, asset.diameter / 2 + 1, asset.azimuth + PHOTO_TURN), altitude: (index + 0.5) * asset.courseHeight };
  }
  const [start, end] = [asset.path[index], asset.path[index + 1]];
  return { at: [0, 1].map((axis) => start[axis] + (end[axis] - start[axis]) * 0.72), altitude: asset.elevation + 1, drop: -20 };
}

/** Plates on the shell that show which course or leg each photo documents. */
function photoFeatures(photos, assets) {
  return photos.map(({ assetId, point, color }) => {
    const asset = assets.find((item) => item.id === assetId);
    const properties = { assetId, point, color };
    if (asset.kind === "tank") {
      const base = point * asset.courseHeight, radius = asset.diameter / 2;
      return polygon([sector(asset.at, radius + 0.1, radius + 0.5, asset.azimuth + PHOTO_TURN, 9)], { ...properties, base: base + 0.3, height: base + asset.courseHeight - 0.3 });
    }
    const [start, end] = [asset.path[point], asset.path[point + 1]], width = pipeWidth(asset);
    const at = (share) => [0, 1].map((axis) => start[axis] + (end[axis] - start[axis]) * share);
    return polygon([strip(at(0.67), at(0.77), width * 1.3)], { ...properties, base: asset.elevation - 0.12, height: asset.elevation + width * 1.1 });
  });
}

/** Radar above an asset, `time` seconds after a reading arrived: rising rings, a sweep, and a band on the measured spot. */
function radarFeatures(asset, index, color, time) {
  const { at, altitude } = asset.kind === "tank" ? { at: asset.at, altitude: asset.height + 2.5 } : { ...cuiAnchor(asset, index), altitude: asset.elevation + 3 };
  const radius = asset.kind === "tank" ? asset.diameter / 2 : 9;
  const solid = (rings, base, height, tint = color) => polygon(rings, { base, height, color: tint });
  const rings = [0, 1, 2].map((offset) => {
    const phase = (time / 2.1 + offset / 3) % 1;
    const outer = radius * (0.35 + 1.75 * phase), width = Math.max(0.35, radius * 0.24 * (1 - phase));
    const base = altitude + phase * 7;
    return solid([circle(at, outer), circle(at, outer - width).reverse()], base, base + 0.25 + 1.1 * (1 - phase));
  });
  const sweep = solid([sector(at, 0.3, radius * 1.45, -time * 150, 13)], altitude - 0.5, altitude - 0.1, RADAR_COLOR);
  const swell = 1.2 + 0.7 * Math.sin(time * 5);
  if (asset.kind === "tank") {
    const base = index * asset.courseHeight;
    return collection([...rings, sweep, solid([circle(at, radius + 0.7 + swell), circle(at, radius + 0.7).reverse()], base + 0.2, base + asset.courseHeight - 0.2)]);
  }
  const width = pipeWidth(asset);
  return collection([...rings, sweep, solid([strip(asset.path[index], asset.path[index + 1], width + 1 + swell)], asset.elevation - 0.6, asset.elevation - 0.2)]);
}

/** The robot's route: a band on the shell or along the pipe, and dashes on the ground where it is carried. */
function routeFeatures(plan) {
  const features = [];
  const solid = (ring, base, height, color = ROUTE_COLOR) => features.push(polygon([ring], { base, height, color }));
  for (const { type, asset, from, to } of plan?.segments ?? []) {
    if (type === "carry") {
      const length = Math.hypot(to.x - from.x, to.y - from.y);
      const at = (metres) => [from.x + ((to.x - from.x) * metres) / length, from.y + ((to.y - from.y) * metres) / length];
      for (let metres = 0; metres + 2 < length; metres += 4) solid(strip(at(metres), at(metres + 2), 0.9), 0.55, 0.85, CARRY_COLOR);
    } else if (asset.kind === "tank") {
      const radius = asset.diameter / 2, turned = turn(from.azimuth, to.azimuth);
      const arc = (Math.abs(turned) * Math.PI * radius) / 180;
      // Straight climbs stay one piece; a helix is cut into short level ones.
      const steps = arc < 0.1 ? 1 : Math.ceil(arc / ROUTE_STEP);
      const halfWidth = Math.max(Math.abs(turned) / steps / 2, (0.4 / radius) * (180 / Math.PI));
      for (let step = 0; step < steps; step += 1) {
        const heights = [step, step + 1].map((i) => from.z + ((to.z - from.z) * i) / steps);
        solid(sector(asset.at, radius + 0.15, radius + 0.75, from.azimuth + (turned * (step + 0.5)) / steps, halfWidth), Math.max(0, Math.min(...heights) - 0.3), Math.max(...heights) + 0.3);
      }
    } else {
      const top = asset.elevation + pipeWidth(asset), line = pipeLine(asset, from, to);
      line.slice(1).forEach((end, i) => {
        if (Math.hypot(end[0] - line[i][0], end[1] - line[i][1]) > 0.01) solid(strip(line[i], end, 0.9), top + 0.05, top + 0.5);
      });
    }
  }
  return collection(features);
}

// ---------------------------------------------------------------- Cinematic terminal: pure state mapping

// Distinct tiers: each is faster, brighter, and deeper in its pulse than the one before it.
const RING_TIERS = {
  healthy: { speed: [0.05, 0.1], beat: [0.1, 0.14], depth: 0.12, glow: [0.5, 0.62] },
  watch: { speed: [0.2, 0.32], beat: [0.28, 0.42], depth: 0.3, glow: [0.85, 1] },
  critical: { speed: [0.5, 0.8], beat: [0.75, 1.1], depth: 0.5, glow: [1.3, 1.6] },
};
const RING_HORIZON_YEARS = 15;
const linear = (hex) => [1, 3, 5].map((at) => (parseInt(hex.slice(at, at + 2), 16) / 255) ** 2.2);

/** Status ring of an assessed tank. The status picks the tier; a shorter remaining life moves it up within the tier. */
export function ringState({ status, governing }) {
  const tier = RING_TIERS[status];
  const life = Number.isFinite(governing.rul) ? Math.max(0, governing.rul) : RING_HORIZON_YEARS;
  const urgency = 1 - Math.min(1, life / RING_HORIZON_YEARS);
  const between = ([low, high]) => low + (high - low) * urgency;
  return { color: linear(COLORS[status]), speed: between(tier.speed), beat: between(tier.beat), depth: tier.depth, glow: between(tier.glow) };
}

/** From cheapest to richest. `scale` and `cap` bound the pixel ratio; `detail` is how many tiers of small steelwork are drawn. */
export const QUALITY = [
  { scale: 0.7, cap: 1, bloom: false, trace: false, detail: 0 },
  { scale: 0.85, cap: 1, bloom: false, trace: false, detail: 1 },
  { scale: 1, cap: 1.25, bloom: true, trace: false, detail: 2 },
  { scale: 1, cap: 1.5, bloom: true, trace: true, detail: 2 },
  { scale: 1, cap: 2, bloom: true, trace: true, detail: 2 },
];
const SLOW_LOAD = 1.2, STEADY_LOAD = 1.08, SETTLE_MS = 1000, TRIAL_MS = 10_000, MAX_HOLD_MS = 120_000;
export const createPacer = (level = 3, hold = 6000, trial = false) => ({ level, hold, trial, load: 1, frames: 0, elapsed: 0, steady: 0 });

/**
 * Next state of the quality controller after one frame. It steps down when the rolling frame time exceeds the budget
 * and tries one step up after a steady spell. A failed trial doubles the wait before the next one.
 */
export function pace(state, frameMs, budgetMs) {
  const sample = Math.min(frameMs / budgetMs, 5);
  const load = state.load + (sample - state.load) * 0.1;
  const next = { ...state, load, frames: state.frames + 1, elapsed: state.elapsed + frameMs, steady: load < STEADY_LOAD ? state.steady + frameMs : 0 };
  if (next.trial && next.elapsed > TRIAL_MS) next.trial = false;
  if (next.elapsed < SETTLE_MS || next.frames < 8) return next;
  if (load > SLOW_LOAD && state.level > 0) {
    return createPacer(Math.max(0, state.level - (load > 2.5 ? 2 : 1)), next.trial ? Math.min(MAX_HOLD_MS, state.hold * 2) : state.hold);
  }
  if (next.steady > state.hold && state.level < QUALITY.length - 1) return createPacer(state.level + 1, state.hold, true);
  return next;
}

/** Steepest tilt that keeps the camera above every roof and rail, so it cannot enter a tank or the ground. */
export function safePitch({ zoom, pitch, latitude, height, fov }) {
  const metresPerPixel = (METRES_PER_PIXEL_Z0 * Math.cos((latitude * Math.PI) / 180)) / 2 ** zoom;
  const distance = (height / 2 / Math.tan((fov * Math.PI) / 360)) * metresPerPixel;
  return Math.min(pitch, (Math.acos(Math.min(1, CAMERA_CLEARANCE / distance)) * 180) / Math.PI);
}

const smooth = (from, to, value) => {
  const share = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return share * share * (3 - 2 * share);
};
/** How present the terminal is: 1 near the plant, 0 on the country map and at the other regions. */
export function scenePresence({ zoom, longitude, latitude }) {
  const [lng, lat] = REGIONS[0].coordinates;
  const kilometres = Math.hypot((longitude - lng) * Math.cos((lat * Math.PI) / 180), latitude - lat) * 111.32;
  return smooth(12.4, 13.9, zoom) * (1 - smooth(5, 9, kilometres));
}

// ---------------------------------------------------------------- Cinematic terminal: procedural geometry

// The open sea lies east-north-east of Sohar. `offshore` turns distances from and along the shore into plant metres.
const SEA = [0.848, 0.53];
const SHORE = 440, SHORE_CURVE = 16000;
const offshore = (out, along, z = 0) => [out * SEA[0] - along * SEA[1], out * SEA[1] + along * SEA[0], z];
const shoreAt = (along) => SHORE + (along * along) / SHORE_CURVE;
const LAMP_ROWS = [-186, -54, 54, 186], LAMP_STEP = 82, LAMP_HEIGHT = 11;
const ROOF = { cone: 0, dome: 1, floating: 2 };
const roofKind = (asset) => (asset.insulated ? ROOF.dome : asset.diameter >= 36 ? ROOF.floating : ROOF.cone);
const ROOF_RISE = [0.14, 0.2], FLOATING_DECK = -1.5;
const roofHeight = (kind, radius, share) => (kind === ROOF.floating ? FLOATING_DECK : ROOF_RISE[kind] * radius * (1 - (kind === ROOF.dome ? share * share : share)));
const WARM = [1, 0.6, 0.28], COOL = [0.72, 0.86, 1];
const STEEL_TONE = [0.42, 0.47, 0.52], DARK_STEEL = [0.16, 0.2, 0.24], CONCRETE = [0.2, 0.19, 0.18], HULL = [0.05, 0.06, 0.08];

/** Repeatable pseudo-random numbers, so the scene is the same on every visit. */
function randomFrom(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** Instance data of the terminal. A box is centre, half sizes, yaw, pitch, colour, emission; a light is place, size, colour, streak. */
function terminalParts(tanks, pipes) {
  const site = [], detail = [], fine = [], maritime = [], tubes = [], siteLights = [], seaLights = [];
  const block = (list, [x, y, z], [length, width, height], color, yaw = 0, emission = 0) =>
    list.push(x, y, z, length / 2, width / 2, height / 2, yaw, 0, ...color, emission);
  const beam = (list, a, b, thickness, color, emission = 0) => {
    const [dx, dy, dz] = [0, 1, 2].map((axis) => b[axis] - a[axis]), flat = Math.hypot(dx, dy);
    list.push((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2, Math.hypot(flat, dz) / 2, thickness / 2, thickness / 2,
      flat > 1e-6 ? Math.atan2(dy, dx) : 0, Math.atan2(dz, flat), ...color, emission);
  };
  const light = (list, at, size, color, power, streak = 0) => list.push(...at, size, ...color.map((channel) => channel * power), streak);
  const ring = (list, centre, radius, z, count, thickness, color) => {
    for (let i = 0; i < count; i += 1) {
      const [a, b] = [i, i + 1].map((step) => [...onCircle(centre, radius, (step / count) * 360), z]);
      beam(list, a, b, thickness, color);
    }
  };

  for (const [west, south, east, north] of BUNDS) {
    for (const y of [south, north]) block(site, [(west + east) / 2, y, 1.2], [east - west, 1.1, 2.4], CONCRETE);
    for (const x of [west, east]) block(site, [x, (south + north) / 2, 1.2], [1.1, north - south, 2.4], CONCRETE);
  }
  for (const { box: [west, south, east, north], height } of BUILDINGS) {
    const centre = [(west + east) / 2, (south + north) / 2], size = [east - west, north - south];
    block(site, [...centre, height / 2], [...size, height], DARK_STEEL);
    block(site, [...centre, height + 0.3], [size[0] - 1.4, size[1] - 1.4, 0.6], STEEL_TONE);
    block(detail, [...centre, height * 0.62], [size[0] + 0.12, size[1] * 0.86, 0.7], WARM, 0, 0.55);
    block(detail, [...centre, height * 0.62], [size[0] * 0.86, size[1] + 0.12, 0.7], WARM, 0, 0.55);
    for (const offset of [-0.25, 0.2]) block(fine, [centre[0] + size[0] * offset, centre[1], height + 1.3], [3.2, 4.2, 1.8], STEEL_TONE);
  }

  for (const asset of tanks) {
    const radius = asset.diameter / 2, { at, height } = asset, kind = roofKind(asset);
    const rail = kind === ROOF.floating ? radius + 0.5 : radius - 0.1;
    const sides = Math.round(radius * 1.7);
    ring(site, at, radius + 0.35, height - 0.35, 48, 0.55, STEEL_TONE);
    if (kind === ROOF.floating) ring(detail, at, radius + 0.55, height - 1.9, 48, 0.4, STEEL_TONE);
    ring(detail, at, radius + 0.45, 0.28, 48, 0.55, DARK_STEEL);
    ring(detail, at, rail, height + 1.15, sides, 0.1, STEEL_TONE);
    ring(fine, at, rail, height + 0.6, sides, 0.07, STEEL_TONE);
    for (let i = 0; i < sides; i += 1) {
      const foot = onCircle(at, rail, (i / sides) * 360);
      beam(fine, [...foot, height - 0.1], [...foot, height + 1.15], 0.09, STEEL_TONE);
    }
    const degrees = (level) => asset.azimuth + 40 + (level * 1.5 * 180) / (0.7 * Math.PI * radius);
    const treads = Math.round(height / 0.7);
    for (let tread = 0; tread < treads; tread += 1) {
      const low = (tread / treads) * height, high = ((tread + 1) / treads) * height, turned = degrees(low);
      const outer = onCircle(at, radius + 1.3, turned), after = onCircle(at, radius + 1.3, degrees(high));
      block(site, [...onCircle(at, radius + 0.7, turned), low + 0.25], [1.25, 1.5, 0.12], STEEL_TONE, (turned * Math.PI) / 180);
      beam(fine, [...outer, low + 0.25], [...outer, low + 1.3], 0.07, STEEL_TONE);
      beam(detail, [...outer, low + 1.3], [...after, high + 1.3], 0.09, STEEL_TONE);
      beam(detail, [...outer, low + 0.15], [...after, high + 0.15], 0.16, DARK_STEEL);
    }
    const landing = degrees(height);
    block(detail, [...onCircle(at, radius + 1, landing), height], [2.6, 3.4, 0.16], STEEL_TONE, (landing * Math.PI) / 180);
    light(siteLights, [...onCircle(at, radius + 1, landing), height + 2.6], 0.5, WARM, 0.8);
    if (kind === ROOF.floating) {
      ring(detail, at, radius * 0.82, height + FLOATING_DECK + 0.2, 40, 0.4, STEEL_TONE);
      beam(detail, [...onCircle(at, radius - 0.6, landing), height], [...onCircle(at, radius * 0.1, landing), height + FLOATING_DECK + 0.3], 0.7, STEEL_TONE);
      for (let leg = 0; leg < 10; leg += 1) {
        const foot = onCircle(at, radius * 0.6, leg * 36);
        beam(fine, [...foot, height + FLOATING_DECK], [...foot, height + FLOATING_DECK + 0.9], 0.3, STEEL_TONE);
      }
    } else {
      const ribs = 16, z = (share) => height + roofHeight(kind, radius, share) + 0.08, stops = [0.08, 0.38, 0.7, 0.98];
      for (let rib = 0; rib < ribs; rib += 1) {
        for (let i = 0; i < 3; i += 1) {
          beam(detail, [...onCircle(at, radius * stops[i], (rib / ribs) * 360), z(stops[i])], [...onCircle(at, radius * stops[i + 1], (rib / ribs) * 360), z(stops[i + 1])], 0.16, STEEL_TONE);
        }
      }
      block(site, [...at, z(0) + 0.6], [1.6, 1.6, 1.5], STEEL_TONE, 0.4);
      for (const turned of [60, 190]) block(fine, [...onCircle(at, radius * 0.55, landing + turned), z(0.55) + 0.35], [1.1, 1.1, 0.9], STEEL_TONE, turned);
    }
    for (const turned of [20, 150, 265]) block(fine, [...onCircle(at, radius + 0.35, asset.azimuth + turned), 1.3], [0.9, 1.1, 1.1], STEEL_TONE, ((asset.azimuth + turned) * Math.PI) / 180);
  }

  pipes.forEach((asset, index) => {
    const width = pipeWidth(asset), centre = asset.elevation + width / 2, row = tanks.length + index;
    let travelled = 0;
    const tube = (a, b, point) => {
      tubes.push(...a, ...b, width / 2, row, point, travelled, asset.insulated ? 1 : 0);
      travelled += Math.hypot(...[0, 1, 2].map((axis) => b[axis] - a[axis]));
    };
    const [first, last] = [asset.path[0], asset.path.at(-1)], closed = first[0] === last[0] && first[1] === last[1];
    if (!closed) tube([...first, 0.4], [...first, centre], 0);
    asset.path.slice(1).forEach((end, leg) => {
      const start = asset.path[leg], length = Math.hypot(end[0] - start[0], end[1] - start[1]);
      const along = [0, 1].map((axis) => (end[axis] - start[axis]) / length), side = [-along[1], along[0]], yaw = Math.atan2(along[1], along[0]);
      tube([...start, centre], [...end, centre], leg);
      const count = Math.max(1, Math.round(length / 20)), half = width / 2 + 0.7;
      for (let i = 0; i < count; i += 1) {
        const at = [0, 1].map((axis) => start[axis] + along[axis] * ((i + 0.5) * length) / count);
        const posts = [-half, half].map((by) => [at[0] + side[0] * by, at[1] + side[1] * by]);
        for (const post of posts) beam(site, [...post, 0], [...post, asset.elevation + 0.1], 0.38, DARK_STEEL);
        block(site, [...at, asset.elevation - 0.2], [0.45, half * 2 + 0.6, 0.4], DARK_STEEL, yaw);
        if (asset.elevation > 4) beam(fine, [...posts[0], 0.6], [...posts[1], asset.elevation - 0.6], 0.16, DARK_STEEL);
      }
      // Cable tray beside the elevated lines completes the pipe-rack corridor.
      if (asset.elevation > 4) block(detail, [(start[0] + end[0]) / 2 + side[0] * half, (start[1] + end[1]) / 2 + side[1] * half, asset.elevation + 0.15], [length, 0.5, 0.18], STEEL_TONE, yaw);
    });
    if (!closed) tube([...last, centre], [...last, 0.4], asset.path.length - 2);
  });

  for (const y of LAMP_ROWS) {
    for (let x = -2; x <= 2; x += 1) {
      beam(site, [x * LAMP_STEP, y, 0], [x * LAMP_STEP, y, LAMP_HEIGHT], 0.28, DARK_STEEL);
      block(detail, [x * LAMP_STEP, y, LAMP_HEIGHT], [1.6, 0.5, 0.2], WARM, 0, 2);
      light(siteLights, [x * LAMP_STEP, y, LAMP_HEIGHT - 0.1], 1, WARM, 1.5);
    }
  }

  // Jetty with a moored tanker, container cranes, breakwater, and ships at anchor.
  const random = randomFrom(2040), seaYaw = Math.atan2(SEA[1], SEA[0]), shoreYaw = seaYaw + Math.PI / 2;
  const line = (from, to, step, draw) => {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]), count = Math.round(length / step);
    for (let i = 0; i <= count; i += 1) draw([0, 1].map((axis) => from[axis] + ((to[axis] - from[axis]) * i) / count), i);
  };
  const root = [286, 190], bend = offshore(SHORE - 20, 190), head = offshore(1180, 190);
  beam(maritime, [...root, 2], [bend[0], bend[1], 4], 3, CONCRETE);
  beam(maritime, [bend[0], bend[1], 5], [head[0], head[1], 5], 5, CONCRETE);
  beam(maritime, [bend[0], bend[1], 8.4], [head[0], head[1], 8.4], 1.1, STEEL_TONE);
  line(bend, head, 32, ([x, y], i) => {
    block(maritime, [x, y, 1], [2, 11, 5], DARK_STEEL, seaYaw);
    if (i % 2 === 0) light(seaLights, [x, y, 13], 1.2, WARM, 1.2, 1);
  });
  block(maritime, offshore(1180, 190, 5), [26, 190, 4], CONCRETE, seaYaw);
  for (const along of [150, 178, 202, 230]) beam(maritime, offshore(1188, along, 7), offshore(1196, along, 27), 1.6, STEEL_TONE);
  const ship = (out, along, length, yaw, lit) => {
    const centre = offshore(out, along), ahead = [Math.cos(yaw), Math.sin(yaw)];
    const at = (share, z) => [centre[0] + ahead[0] * length * share, centre[1] + ahead[1] * length * share, z];
    block(maritime, at(0, 5), [length, length * 0.17, 12], HULL, yaw);
    block(maritime, at(0.5, 7), [length * 0.1, length * 0.1, 11], HULL, yaw);
    block(maritime, at(-0.4, 19), [length * 0.09, length * 0.15, 18], [0.3, 0.32, 0.34], yaw);
    block(maritime, at(-0.4, 23), [length * 0.092, length * 0.152, 1.2], WARM, yaw, 1.3);
    block(maritime, at(-0.46, 30), [6, 7, 14], HULL, yaw);
    for (let i = 0; i < lit; i += 1) light(seaLights, at(-0.34 + (0.82 * i) / lit, 15), 1.1, i % 3 ? WARM : COOL, 1.1, 1);
    light(seaLights, at(-0.4, 32), 1.4, COOL, 1.6, 1);
  };
  ship(1228, 190, 230, shoreYaw, 9);
  for (const [out, along, length, yaw] of [[2700, 900, 210, 0.4], [3900, 2600, 250, 1.1], [4800, 500, 230, 0.2], [3300, -900, 190, 0.9], [6100, 3900, 260, 0.6], [5600, 1900, 240, 1.4]]) ship(out, along, length, yaw, 6);

  const quay = { out: SHORE + 120, from: 620, to: 1320 };
  block(maritime, offshore(quay.out - 90, (quay.from + quay.to) / 2, 1.5), [230, quay.to - quay.from, 4], CONCRETE, seaYaw);
  for (let along = quay.from + 70; along < quay.to; along += 118) {
    const at = (out, by, z) => offshore(quay.out + out, along + by, z);
    for (const [out, by] of [[-28, -9], [-28, 9], [2, -9], [2, 9]]) beam(maritime, at(out, by, 3), at(out, by, 42), 1.7, DARK_STEEL);
    for (const by of [-9, 9]) beam(maritime, at(-28, by, 20), at(2, by, 20), 1.3, DARK_STEEL);
    beam(maritime, at(-46, 0, 43), at(58, 0, 43), 3, DARK_STEEL);
    beam(maritime, at(0, 0, 43), at(-6, 0, 66), 1.8, DARK_STEEL);
    beam(maritime, at(-6, 0, 66), at(50, 0, 44), 0.7, DARK_STEEL);
    beam(maritime, at(-6, 0, 66), at(-40, 0, 44), 0.7, DARK_STEEL);
    for (const out of [-34, -8, 20, 48]) light(seaLights, at(out, 0, 41), 1.5, COOL, 1.5, 1);
    light(seaLights, at(-6, 0, 67), 1.3, [1, 0.12, 0.08], 1.3);
  }
  for (let along = quay.from + 20; along < quay.to; along += 26) {
    for (const out of [-150, -118]) if (random() > 0.2) block(maritime, offshore(quay.out + out, along, 7), [13, 24, 5 + Math.floor(random() * 3) * 2.6], [0.12 + random() * 0.14, 0.1 + random() * 0.08, 0.1 + random() * 0.1], seaYaw);
  }
  for (let along = 560; along < 1750; along += 22) block(maritime, offshore(1750 - ((along - 1150) / 46) ** 2, along, 1), [13 + random() * 6, 24, 5 + random() * 2], [0.07, 0.07, 0.07], seaYaw + random());
  for (const [along, color] of [[560, [0.1, 1, 0.4]], [1750, [1, 0.1, 0.06]]]) light(seaLights, offshore(1750 - ((along - 1150) / 46) ** 2, along, 9), 2, color, 1.8, 1);

  // Shoreline towns: dense along the water, thinner inland. A curved shore puts water in front of the far lights.
  for (let i = 0; i < 620; i += 1) {
    const along = (random() < 0.5 ? -1 : 1) * (700 + 11500 * random() ** 1.25), inland = 20 + 1500 * random() ** 3.4;
    const near = Math.abs(along) < 1500;
    light(seaLights, offshore(shoreAt(along) - inland, along, 5 + random() * 11), 1.6 + random() * 2.2, random() < 0.76 ? WARM : COOL, 0.35 + 1.5 * random() ** 3, near || inland > 160 ? 0 : 1);
  }
  return { site, detail, fine, maritime, tubes, siteLights, seaLights };
}

// ---------------------------------------------------------------- Cinematic terminal: shaders

const number = (value) => Number(value).toFixed(5);
const vector = (values) => `vec${values.length}(${values.map(number).join(",")})`;

const glslCommon = (tankCount) => `#version 300 es
precision highp float; precision highp int; precision highp samplerCube;
#define TANKS ${tankCount}
layout(std140) uniform Frame {
  mat4 uView;
  vec4 uRayX, uRayY, uRayZ;
  vec4 uEye;    // plant metres, time
  vec4 uScreen; // width, height, focal length (px)
  vec4 uMode;   // presence, traced reflections, satellite, metal-loss colours
  vec4 uTank[TANKS]; // x, y, radius, height
  vec4 uRing[TANKS]; // linear colour x glow, pulse
  vec4 uSpin[TANKS]; // angle, pulse phase, roof kind, insulated
};
const vec2 SEA = ${vector(SEA)};
const vec3 MOON = normalize(vec3(.84,.50,.21));
const float PI = 3.14159265;
float hash(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float noise(vec2 p){
  vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);
}
float fbm(vec2 p){ return noise(p)*.55+noise(p*2.13+7.1)*.29+noise(p*4.31+3.7)*.16; }
// Keeps far geometry inside the map's far plane without changing its place on screen.
vec4 toClip(vec3 p){ vec4 c=uView*vec4(p,1.); c.z=min(c.z,c.w*.99995); return c; }
`;

const GLSL_SKY = `
vec3 sky(vec3 d){
  float h=max(d.z,0.);
  vec2 f=normalize(d.xy+1e-5);
  float west=pow(dot(f,vec2(-.82,.57))*.5+.5,4.2);
  vec3 c=mix(vec3(.030,.062,.118),vec3(.0028,.0068,.021),1.-exp(-h*3.4));
  c+=vec3(.020,.056,.080)*exp(-h*10.);
  c+=mix(vec3(.020,.022,.030),vec3(.50,.165,.052),west)*exp(-h*mix(15.,10.,west));
  c+=vec3(.11,.04,.062)*west*exp(-h*4.5);
  float port=pow(max(dot(f,normalize(vec2(-.02,1.))),0.),60.)+.6*pow(max(dot(f,normalize(vec2(-.5,.86))),0.),90.)+.5*pow(max(dot(f,normalize(vec2(.5,-.86))),0.),70.);
  c+=vec3(.26,.125,.045)*port*exp(-h*17.);
  float m=max(dot(d,MOON),0.);
  return c*.66+vec3(.44,.52,.64)*(pow(m,420.)*.35+pow(m,48.)*.030);
}
`;

const GLSL_LIGHT = `
uniform samplerCube uEnv;
vec3 env(vec3 d,float rough){ vec3 e=textureLod(uEnv,d,rough*5.).rgb; return e*e; }
vec3 haze(vec3 c,vec3 p){
  vec3 v=p-uEye.xyz; float l=length(v);
  float f=1.-exp(-pow(l/2900.,1.2)*mix(.72,1.15,exp(-max(p.z,0.)/22.)));
  return mix(c,env(vec3(v.xy/l,.035),.45),f);
}
vec3 tone(vec3 c){
  c*=1.5; c=c*(2.51*c+.03)/(c*(2.43*c+.59)+.14);
  return pow(clamp(c,0.,1.),vec3(.4545))+(hash(gl_FragCoord.xy)-.5)/255.;
}
// Light that is added to the picture keeps its hue instead of washing out to white.
vec3 glowTone(vec3 c){ c/=1.+.32*max(c.r,max(c.g,c.b)); return pow(clamp(c,0.,1.),vec3(.4545)); }
// A flat derivative would divide by zero, and the glow passes would spread the result over whole blocks.
float stroke(float x,float half_,float px){ px=max(px,1e-4); return (1.-smoothstep(half_,half_+px,abs(x)))*min(1.,2.*half_/px); }
// Ring light that reaches a place on the ground, blurred over "w" metres.
vec3 ringAt(vec2 p,float w){
  vec3 sum=vec3(0);
  for(int i=0;i<TANKS;i++){ float d=length(p-uTank[i].xy)-uTank[i].z-4.; sum+=uRing[i].rgb*exp(-d*d/(w*w+5.))*(2.6/sqrt(w*w+5.)); }
  return sum;
}
// Flood lights on the service roads: diffuse in rgb, highlight in a.
vec4 lamps(vec3 p,vec3 n,vec3 v,float gloss){
  float x=clamp(round(p.x/${number(LAMP_STEP)}),-2.,2.)*${number(LAMP_STEP)};
  float rows[4]=float[4](${LAMP_ROWS.map(number).join(",")});
  float d=0.,s=0.;
  for(int i=0;i<4;i++){
    vec3 l=vec3(x,rows[i],${number(LAMP_HEIGHT)})-p; float q=dot(l,l); l*=inversesqrt(q);
    float w=max(1.-q/1681.,0.); w*=w/(1.+q/150.);
    d+=w*max(dot(n,l),0.); s+=w*pow(max(dot(n,normalize(l-v)),0.),gloss);
  }
  return vec4(vec3(1.,.60,.29)*d,s);
}
// Nearest tank shell along a ray: distance in x, tank in y (-1 for none).
vec2 trace(vec3 o,vec3 d,int skip){
  vec2 best=vec2(1e9,-1.); float a=max(dot(d.xy,d.xy),1e-6);
  for(int i=0;i<TANKS;i++){
    if(i==skip) continue;
    vec2 c=o.xy-uTank[i].xy; float b=dot(c,d.xy), k=b*b-a*(dot(c,c)-uTank[i].z*uTank[i].z);
    if(k<=0.) continue;
    float t=(-b-sqrt(k))/a, z=o.z+t*d.z;
    if(t>.02&&t<best.x&&z>0.&&z<uTank[i].w) best=vec2(t,float(i));
  }
  return best;
}
vec3 reflectedShell(vec3 q,int i,vec3 d){
  vec3 n=vec3((q.xy-uTank[i].xy)/uTank[i].z,0);
  vec3 r=reflect(d,n); r.z=r.z*.4+.1;
  float weld=.86+.14*smoothstep(.0,.12,abs(fract(q.z/2.44)-.5)*2.);
  return env(normalize(r),.42)*weld*.9+uRing[i].rgb*.55/(1.+q.z*q.z/8.)+lamps(q,n,d,40.).rgb*.10;
}
`;

const SCREEN_VERTEX = "out vec2 vNdc; void main(){ vNdc=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.); gl_Position=vec4(vNdc,0.,1.); }";

const SHADERS = {
  // Sky, sea, and land in one full-screen pass: the plane is intersected per pixel, so it reaches the true horizon.
  backdrop: [SCREEN_VERTEX, `${GLSL_SKY}${GLSL_LIGHT}
in vec2 vNdc; out vec4 o;
float boxAt(vec2 p,vec4 b){ vec2 q=abs(p-(b.xy+b.zw)*.5)-(b.zw-b.xy)*.5; return length(max(q,0.))+min(max(q.x,q.y),0.); }
float seaAt(vec2 p){
  float b=dot(p,vec2(-SEA.y,SEA.x));
  return dot(p,SEA)-${number(SHORE)}-b*b/${number(SHORE_CURVE)}+(noise(p/170.)-.5)*90.*smoothstep(450.,1700.,abs(b));
}
vec2 slope(vec2 p,float t){
  vec2 e=vec2(.35,0.), a=p*vec2(.16,.10)+vec2(t*.22,-t*.13), b=p*vec2(.055,.083)-vec2(t*.09,t*.06);
  float n=noise(a),m=noise(b);
  return vec2(n-noise(a+e),n-noise(a+e.yx))*.42+vec2(m-noise(b+e),m-noise(b+e.yx))*.34;
}
vec3 water(vec3 p,vec3 d,float foot,float s){
  vec2 g=slope(p.xy,uEye.w)/(1.+foot*.10);
  vec3 n=normalize(vec3(g,1.)), r=reflect(d,n); r.z=abs(r.z)+.012;
  float f=.02+.98*pow(1.-max(-dot(d,n),0.),5.);
  vec3 c=env(normalize(r),.10+min(foot*.006,.25))*min(f*1.15,1.)+vec3(.0016,.0065,.0105);
  vec3 h=normalize(MOON-d); vec2 e=h.xy/h.z+g*1.6;
  float sparkle=.35+1.9*pow(noise(p.xy*vec2(.5,.34)+uEye.w*vec2(.5,-.4)),3.);
  c+=vec3(.62,.72,.86)*exp(-dot(e,e)/.016)*sparkle*.34;
  float surf=smoothstep(9.,0.,s)*smoothstep(-.5,1.5,s)*noise(p.xy*.35+uEye.w*.25);
  return c+vec3(.05,.065,.075)*surf;
}
void main(){
  vec3 d=normalize(uRayX.xyz*vNdc.x+uRayY.xyz*vNdc.y+uRayZ.xyz), c; float a=1.;
  if(d.z>-2e-4){
    c=mix(env(vec3(d.xy,.035),.45),sky(d),smoothstep(0.,.05,d.z));
    vec2 q=d.xy/(1.+d.z)*150., i=floor(q); float k=hash(i);
    vec2 at=fract(q)-.5-(vec2(hash(i+3.1),hash(i+8.7))-.5)*.6;
    c+=vec3(.75,.85,1.)*step(.955,k)*exp(-dot(at,at)*150.)*(.25+.75*hash(i+1.7))*smoothstep(.04,.3,d.z)*(.8+.2*sin(uEye.w*1.3+k*900.))*.7;
    float m=dot(d,MOON); c+=vec3(1.3,1.25,1.12)*smoothstep(.999905,.99993,m);
    // The Hajar range stands behind the coastal plain.
    float az=atan(d.y,d.x)*7., ridge=(.012+.030*fbm(vec2(az,2.)))*smoothstep(.05,.55,dot(normalize(d.xy),-SEA));
    c=mix(c,env(vec3(d.xy,.035),.45)*mix(1.,.50,smoothstep(0.,.018,d.z)),smoothstep(ridge+.0016,ridge-.0016,d.z)*smoothstep(0.,.006,ridge));
  } else {
    float t=-uEye.z/d.z, px=t/uScreen.z, foot=px/max(-d.z,.02); vec3 p=uEye.xyz+d*t; p.z=0.;
    float s=seaAt(p.xy), pad=boxAt(p.xy,${vector(PLANT_PAD)});
    float onPad=1.-smoothstep(-.5,1.5+px,pad);
    vec3 shore=vec3(0), land=vec3(0);
    float sat=uMode.z;
    if(s>-4.) shore=water(p,d,foot,s);
    if(s<4.+foot){
      float bund=${BUNDS.map((bund) => `step(boxAt(p.xy,${vector(bund)}),0.)`).join("+")};
      float grain=fbm(p.xy*.05), wet=smoothstep(.40,.66,grain)*onPad;
      vec3 albedo=mix(vec3(.050,.044,.038)*(.5+fbm(p.xy*.012)),mix(vec3(.060,.064,.068),vec3(.072,.066,.060),bund)*(.72+.5*noise(p.xy*.9)*exp(-px*2.)+.1*grain),onPad);
      if(onPad>0.){ vec2 j=abs(fract(p.xy/12.+.5)-.5)*12.; albedo*=1.-.42*max(stroke(j.x,.06,foot),stroke(j.y,.06,foot))*onPad; }
      vec3 n=vec3(0,0,1); n.xy+=(vec2(noise(p.xy*.55),noise(p.yx*.55+9.))-.5)*mix(.05,.012,wet);
      n=normalize(n); vec3 r=reflect(d,n); r.z=max(r.z,.01);
      float rough=mix(.52,.06,wet), f=mix(.045,.07,wet)+.93*pow(1.-max(-dot(d,n),0.),5.)*mix(.35,1.,wet);
      vec3 mirror=env(r,rough); float contact=1.;
      vec3 ring=vec3(0);
      if(pad<60.){
        if(uMode.y>.5){
          vec2 hit=trace(vec3(p.xy,.01),r,-1);
          if(hit.y>=0.){ vec3 q=p+r*hit.x; mirror=mix(mirror,reflectedShell(q,int(hit.y),r),mix(exp(-q.z*.16),1.,wet)*.95); }
        }
        ring=ringAt(p.xy,7.)*1.5+ringAt(p.xy,1.2)*.35;
        for(int i=0;i<TANKS;i++) contact=min(contact,.34+.66*smoothstep(-.5,7.,length(p.xy-uTank[i].xy)-uTank[i].z));
      }
      vec4 lamp=lamps(p,n,d,mix(30.,260.,wet));
      land=albedo*(env(vec3(0,0,1),1.)*2.2+lamp.rgb*3.4+vec3(.10,.14,.20)*.6)*contact+albedo*ring*5.2+mirror*f*1.35*mix(contact,1.,.5)+vec3(1.,.62,.32)*lamp.a*mix(.02,.5,wet);
    }
    c=mix(land,shore,smoothstep(-px,px+1.,s));
    c=haze(c,p);
    a=mix(1.,max(max(onPad,.46),smoothstep(1800.,5200.,t)),sat);
  }
  a*=uMode.x; o=vec4(tone(c)*a,a);
}`],

  shell: [`layout(location=0) in vec3 aUnit; out vec3 vPos; out vec2 vRim; flat out int vTank;
void main(){ vec4 t=uTank[gl_InstanceID]; vTank=gl_InstanceID; vRim=aUnit.xy; vPos=vec3(t.xy+aUnit.xy*t.z,aUnit.z*t.w); gl_Position=toClip(vPos); }`, `${GLSL_LIGHT}
uniform sampler2D uPoints; uniform int uEmissive;
in vec3 vPos; in vec2 vRim; flat in int vTank; out vec4 o;
void main(){
  vec4 tank=uTank[vTank]; float clad=uSpin[vTank].w;
  vec3 v=normalize(vPos-uEye.xyz), n=vec3(normalize(vRim),0), t=vec3(-n.y,n.x,0);
  float z=vPos.z, level=z/2.44, row=min(floor(level),tank.w/2.44-1.), up=fract(level)*2.44;
  vec4 point=texelFetch(uPoints,ivec2(int(row+.01),vTank),0); vec3 mark=pow(point.rgb,vec3(2.2));
  float pz=fwidth(z), ps=(fwidth(vRim.x)+fwidth(vRim.y))*tank.z, angle=atan(n.y,n.x);
  float outside=step(dot(n,v),0.);
  // A thin luminous seam marks the courses whose own status is not healthy.
  vec3 seam=mark*point.a*(1.-uMode.w)*stroke(up-.32,.075,pz)*1.6*outside;
  if(uEmissive==1){ o=vec4(seam,1.); return; }
  float plates=floor(2.*PI*tank.z/9.), u=angle/(2.*PI)*plates+.5*mod(row,2.);
  float plate=hash(vec2(floor(u),row+float(vTank)*19.)), weld=stroke(min(up,2.44-up),.05,pz), joint=stroke((abs(fract(u+.5)-.5))*9.,.045,ps)*(1.-clad);
  vec2 q=vRim*tank.z*.42+vec2(z*.55,-z*.47)+float(vTank)*13.;
  float e=.25,b0=noise(q);
  vec2 warp=vec2(noise(q+vec2(e,0))-b0,noise(q+vec2(0,e))-b0);
  float brushed=noise(vec2(z*9.,angle*tank.z*.35))*exp(-pz*5.);
  n+=t*warp.x*.085+vec3(0,0,1)*(warp.y*.07+(smoothstep(.22,0.,up)-smoothstep(2.22,2.44,up))*.10*exp(-pz*3.)+(brushed-.5)*.05*exp(-pz*5.));
  n+=t*clad*cos(angle*floor(2.*PI*tank.z/.85))*.34*exp(-ps*2.6);
  n=normalize(n); if(outside<.5) n=-n;
  float rough=mix(.24+.10*plate,.40,clad)+.12*brushed;
  vec3 metal=mix(vec3(.60,.645,.69),vec3(.70,.69,.66),clad)*(.90+.14*plate);
  metal=mix(metal,mark*1.15+.02,uMode.w*.82);
  float facing=max(-dot(n,v),0.), f=pow(1.-facing,5.);
  vec3 r=reflect(v,n);
  // Brushing stretches the lobe upright, so a shell seen from above still carries the night horizon.
  vec3 sheen=env(normalize(vec3(r.xy,r.z*.34+.085)),rough)*2.6;
  float ao=mix(.45,1.,smoothstep(0.,3.,z))*mix(.72,1.,smoothstep(0.,1.3,tank.w-z));
  vec3 mirror=vec3(0);
  if(r.z<-.004&&outside>.5){
    float run=z/-r.z; vec3 g=vPos+r*run; bool open=true;
    if(uMode.y>.5){
      vec2 hit=trace(vPos,r,vTank);
      if(hit.y>=0.&&hit.x<run){ vec3 h=vPos+r*hit.x; sheen=mix(sheen,reflectedShell(h,int(hit.y),r)*1.5,.7*exp(-hit.x/190.)); open=false; }
    }
    if(open) mirror=ringAt(g.xy,.8+run*rough*.5)*.85*exp(-run/90.)+lamps(vec3(g.xy,0),vec3(0,0,1),r,20.).rgb*.10;
  }
  vec4 lamp=lamps(vPos,n,v,mix(70.,26.,clad));
  vec3 moon=vec3(.30,.38,.50)*(max(dot(n,MOON),0.)*.16+pow(max(dot(n,normalize(MOON-v)),0.),60.)*.9);
  float sweep=.82+.18*sin(angle*3.-uSpin[vTank].x*3.);
  vec3 bounce=uRing[vTank].rgb*outside*sweep*(.62/(1.+z*z/5.)+.07*exp(-z*.16));
  vec3 c=metal*mix(1.,1.5,f)*(sheen*ao+mirror+moon)+metal*(lamp.rgb*.30*ao+env(n,1.)*.30)+vec3(1.,.66,.36)*lamp.a*.55+metal*bounce+mark*uMode.w*.030;
  c*=1.-.40*weld-.26*joint; c+=metal*sheen*weld*.10;
  c*=mix(.34,1.,outside);
  o=vec4(tone(haze(c,vPos)+seam),1.)*uMode.x;
}`],

  roof: [`layout(location=0) in vec3 aUnit; out vec3 vPos; out vec3 vNormal; out vec3 vDisc; flat out int vTank;
void main(){
  vec4 t=uTank[gl_InstanceID]; float kind=uSpin[gl_InstanceID].z, k=aUnit.z, z, s;
  if(kind>1.5){ z=${number(FLOATING_DECK)}; s=0.; } else if(kind>.5){ z=${number(ROOF_RISE[1])}*t.z*(1.-k*k); s=${number(ROOF_RISE[1] * 2)}*k; } else { z=${number(ROOF_RISE[0])}*t.z*(1.-k); s=${number(ROOF_RISE[0])}; }
  vTank=gl_InstanceID; vDisc=aUnit; vNormal=normalize(vec3(aUnit.xy*s,1.));
  vPos=vec3(t.xy+aUnit.xy*k*(t.z+(kind>1.5?-.05:.3)),t.w+z); gl_Position=toClip(vPos);
}`, `${GLSL_LIGHT}
uniform int uEmissive; in vec3 vPos; in vec3 vNormal; in vec3 vDisc; flat in int vTank; out vec4 o;
void main(){
  if(uEmissive==1){ o=vec4(0,0,0,1); return; }
  float radius=uTank[vTank].z, deck=step(1.5,uSpin[vTank].z), k=vDisc.z, px=max(fwidth(vPos.x),fwidth(vPos.y));
  vec3 v=normalize(vPos-uEye.xyz), n=normalize(vNormal);
  vec2 q=vPos.xy*.33; float a=atan(vDisc.y,vDisc.x), b=noise(q);
  n=normalize(n+vec3(b-noise(q+vec2(.3,0)),b-noise(q+vec2(0,.3)),0)*.085);
  float wet=deck*smoothstep(.46,.62,fbm(vPos.xy*.13+float(vTank)*5.)), ringId=floor(k*4.);
  float sheets=8.+ringId*8., sheet=hash(vec2(floor((a/(2.*PI)+.5)*sheets),ringId+float(vTank)*7.));
  float lap=max(stroke((abs(fract(k*4.+.5)-.5))*radius*.25,.05,px),stroke((abs(fract((a/(2.*PI)+.5)*sheets+.5)-.5))*2.*PI*k*radius/sheets,.05,px));
  float rough=mix(.25+.12*sheet,.05,wet), f=pow(1.-max(-dot(n,v),0.),5.);
  vec3 metal=mix(vec3(.60,.645,.69),vec3(.34,.37,.40),deck)*(.9+.16*sheet);
  vec3 r=reflect(v,n); r.z=max(r.z,.01);
  vec3 c=metal*mix(1.,1.45,f)*env(normalize(r),rough)*1.8+metal*(env(vec3(0,0,1),1.)*1.5+vec3(.30,.38,.50)*(.05+pow(max(dot(n,normalize(MOON-v)),0.),mix(50.,300.,wet))*1.1));
  c+=metal*uRing[vTank].rgb*.012;
  if(deck>.5) c*=mix(.45,1.,smoothstep(1.,.90,k))*(.8+.2*step(k,.82));
  c*=1.-.36*lap;
  o=vec4(tone(haze(c,vPos)),1.)*uMode.x;
}`],

  // Every beam, rail, tread, post, crane, and hull is one instanced box.
  box: [`layout(location=0) in vec3 aUnit; layout(location=1) in vec3 aAt; layout(location=2) in vec3 aHalf; layout(location=3) in vec2 aTurn; layout(location=4) in vec4 aTone; layout(location=5) in vec3 aFace;
out vec3 vPos; out vec3 vNormal; out vec3 vRing; flat out vec4 vTone;
void main(){
  float cy=cos(aTurn.x),sy=sin(aTurn.x),cp=cos(aTurn.y),sp=sin(aTurn.y);
  vec3 x=vec3(cy*cp,sy*cp,sp), y=vec3(-sy,cy,0), z=cross(x,y);
  // Thin steel keeps about a pixel of width, so distant rails shimmer less.
  float px=length(aAt-uEye.xyz)/uScreen.z*.42; vec3 s=max(aHalf,vec3(px));
  vPos=aAt+x*aUnit.x*s.x+y*aUnit.y*s.y+z*aUnit.z*s.z; vNormal=x*aFace.x+y*aFace.y+z*aFace.z; vTone=aTone;
  vRing=vec3(0);
  for(int i=0;i<TANKS;i++){ vec2 q=vPos.xy-uTank[i].xy; float d=length(q)-uTank[i].z-4.; vRing+=uRing[i].rgb*exp(-(d*d)/70.-vPos.z*.22)*(.45+.55*max(0.,.3-vNormal.z*.7-dot(vNormal.xy,q/max(length(q),.1))*.7)); }
  gl_Position=toClip(vPos);
}`, `${GLSL_LIGHT}
uniform int uEmissive; in vec3 vPos; in vec3 vNormal; in vec3 vRing; flat in vec4 vTone; out vec4 o;
void main(){
  if(uEmissive==1){ o=vec4(vTone.rgb*vTone.a,1.); return; }
  vec3 v=normalize(vPos-uEye.xyz), n=normalize(vNormal), r=reflect(v,n);
  r.z=r.z*.6+.12;
  vec4 lamp=lamps(vPos,n,v,24.);
  vec3 c=vTone.rgb*(env(n,1.)*1.1+env(normalize(r),.5)*.9+lamp.rgb*1.0+vec3(.30,.38,.50)*max(dot(n,MOON),0.)*.22+vRing*.8)+vec3(1.,.66,.36)*lamp.a*.06;
  c*=mix(.55,1.,smoothstep(0.,2.,vPos.z));
  o=vec4(tone(haze(c,vPos)+vTone.rgb*vTone.a),1.)*uMode.x;
}`],

  pipe: [`layout(location=0) in vec4 aUnit; layout(location=1) in vec3 aFrom; layout(location=2) in vec3 aTo; layout(location=3) in vec4 aInfo; layout(location=4) in float aClad;
out vec3 vPos; out vec3 vNormal; out vec3 vRing; out vec2 vAlong; flat out vec3 vInfo;
void main(){
  vec3 x=normalize(aTo-aFrom), y=abs(x.z)>.9?vec3(0,1,0):normalize(vec3(-x.y,x.x,0)), z=cross(x,y);
  float round_=sqrt(1.-aUnit.y*aUnit.y);
  vNormal=x*aUnit.y+(y*aUnit.z+z*aUnit.w)*round_; vPos=mix(aFrom,aTo,aUnit.x)+vNormal*aInfo.x;
  vAlong=vec2(aInfo.w+length(aTo-aFrom)*aUnit.x+aUnit.y*aInfo.x,abs(x.z)>.9?0.:1.); vInfo=vec3(aInfo.yz,aClad);
  vRing=vec3(0);
  for(int i=0;i<TANKS;i++){ float d=length(vPos.xy-uTank[i].xy)-uTank[i].z-4.; vRing+=uRing[i].rgb*exp(-d*d/90.-vPos.z*.12); }
  gl_Position=toClip(vPos);
}`, `${GLSL_LIGHT}
uniform sampler2D uPoints; uniform int uEmissive; in vec3 vPos; in vec3 vNormal; in vec3 vRing; in vec2 vAlong; flat in vec3 vInfo; out vec4 o;
void main(){
  vec3 mark=pow(texelFetch(uPoints,ivec2(int(vInfo.y+.5),int(vInfo.x+.5)),0).rgb,vec3(2.2)), n=normalize(vNormal);
  float m=vAlong.x, px=fwidth(m), side=length(n.xy);
  // A slim light line on the crown with slow comets that follow the flow.
  float line_=stroke(side,.20,fwidth(side))*step(0.,n.z)*vAlong.y, comet=fract(m/38.-uEye.w*.16);
  vec3 flow=mark*line_*(.24+1.5*pow(comet,9.)*smoothstep(1.,.985,comet));
  if(uEmissive==1){ o=vec4(flow,1.); return; }
  vec3 v=normalize(vPos-uEye.xyz);
  float flange=stroke((abs(fract(m/11.+.5)-.5))*11.,.20,px), band=stroke((abs(fract(m/2.2+.5)-.5))*2.2,.05,px)*vInfo.z;
  vec3 r=reflect(v,n); r.z=r.z*.7+.1;
  vec3 metal=mix(vec3(.46,.50,.54),vec3(.68,.67,.63),vInfo.z); metal=mix(metal,mark,mix(.10,.8,uMode.w));
  vec4 lamp=lamps(vPos,n,v,46.);
  vec3 c=metal*(env(normalize(r),mix(.28,.40,vInfo.z))*1.7+env(n,1.)*.5+lamp.rgb*.7+vRing*.42+vec3(.30,.38,.50)*pow(max(dot(n,normalize(MOON-v)),0.),50.)*.8)+vec3(1.,.66,.36)*lamp.a*.45+mark*uMode.w*.03;
  c*=(1.-.38*band)*mix(1.,.62,flange)*mix(.5,1.,smoothstep(-1.,.5,n.z));
  o=vec4(tone(haze(c,vPos)+flow),1.)*uMode.x;
}`],

  // Three stacked layers per tank. Light only: it is added to the picture and never hides geometry.
  ring: [`layout(location=0) in vec3 aUnit; out vec2 vRim; out float vRadius; out float vAcross; flat out int vTank; flat out int vLayer;
void main(){
  vTank=gl_InstanceID/3; vLayer=gl_InstanceID%3; vec4 t=uTank[vTank]; vec3 from=vec3(.7,3.3,5.7), to=vec3(3.1,5.5,9.2), z=vec3(.35,.95,1.6);
  vAcross=mix(from[vLayer],to[vLayer],aUnit.z); vRadius=t.z+vAcross; vRim=aUnit.xy;
  gl_Position=toClip(vec3(t.xy+aUnit.xy*vRadius,z[vLayer]));
}`, `${GLSL_LIGHT}
uniform int uEmissive; in vec2 vRim; in float vRadius; in float vAcross; flat in int vTank; flat in int vLayer; out vec4 o;
float arcs(float turns,float count,float fill,float px){ float f=abs(fract(turns*count)-.5); return 1.-smoothstep(fill*.5-px*count,fill*.5+px*count,f); }
void main(){
  float spin=uSpin[vTank].x, px=fwidth(vAcross), turn=atan(vRim.y,vRim.x)/(2.*PI), pt=(fwidth(vRim.x)+fwidth(vRim.y))/(2.*PI)+1e-5, b=0.;
  vec3 color=uRing[vTank].rgb;
  if(vLayer==0){
    b=stroke(vAcross-1.5,.13,px)*1.5+exp(-pow((vAcross-1.5)/.55,2.))*.34;
    b+=stroke(vAcross-2.45,.06,px)*.55;
  } else if(vLayer==1){
    float w=turn+spin/(2.*PI), head=fract(w*3.);
    b=stroke(vAcross-4.4,.34,px)*arcs(w,3.,.62,pt)*(.25+.95*head*head);
    b+=stroke(vAcross-3.7,.05,px)*.45;
  } else {
    float w=turn-spin*.55/(2.*PI), ticks=floor(vRadius*1.1)*2.;
    b=stroke(vAcross-7.,.42,px)*mix(arcs(w,ticks,.26,pt),.26,smoothstep(.15,.5,pt*ticks))*.50;
    b+=stroke(vAcross-7.9,.05,px)*.5+stroke(vAcross-8.6,.10,px)*arcs(w,4.,.20,pt)*1.5;
  }
  b*=1.+uRing[vTank].a*sin(uSpin[vTank].y*2.*PI-vAcross*.55);
  vec3 c=color*b*1.35;
  o=uEmissive==1?vec4(c*.8,0.):vec4(glowTone(c)*uMode.x,0.);
}`],

  light: [`layout(location=0) in vec2 aUnit; layout(location=1) in vec4 aAt; layout(location=2) in vec4 aTone; uniform int uEmissive;
out vec2 vAt; out vec3 vTone; flat out float vStreak;
void main(){
  // Each light has two instances: the lamp, and its broken reflection on the water below it.
  bool streak=(gl_InstanceID&1)==1; vec3 p=aAt.xyz; float d=length(p-uEye.xyz), px=aAt.w*uScreen.z/d, size=max(px*2.2,2.1*uScreen.w);
  vec4 c=uView*vec4(p,1.); vec2 q=aUnit*size;
  if(streak){
    vec4 w=uView*vec4(p.xy,0.,1.); c=w; float length_=(p.z*2.6+18.)*uScreen.z/d+5.*uScreen.w;
    q=vec2(aUnit.x*max(size*.55,1.3*uScreen.w),(aUnit.y*.5-.5)*length_);
  }
  c.xy+=q*2./uScreen.xy*c.w; c.z=min(c.z,c.w*.99995); c.z-=c.w*2e-5;
  vAt=aUnit; vStreak=streak?1.:0.; float seed=fract(p.x*.137+p.y*.071);
  vTone=aTone.rgb*exp(-d/9000.)*(.9+.1*sin(uEye.w*(1.+seed*2.)+seed*40.))*min(1.,.45+px);
  if(streak&&(aTone.w<.5||uEmissive==1)||c.w<1.) c=vec4(2.,2.,2.,1.);
  gl_Position=c;
}`, `${GLSL_LIGHT}
uniform int uEmissive; in vec2 vAt; in vec3 vTone; flat in float vStreak; out vec4 o;
void main(){
  float b;
  if(vStreak>.5){ float y=.5-vAt.y*.5; b=exp(-vAt.x*vAt.x*4.)*exp(-y*2.6)*(1.-smoothstep(.8,1.,y))*(.25+.9*noise(vec2(gl_FragCoord.x*.03,gl_FragCoord.y*.42+uEye.w*1.6)))*.34; }
  else { float r=dot(vAt,vAt); b=exp(-r*9.)*1.6+exp(-r*3.)*.16*(1.-smoothstep(.6,1.,r)); }
  vec3 c=vTone*b; o=uEmissive==1?vec4(c,0.):vec4(glowTone(c)*uMode.x,0.);
}`],

  // Environment: the sky is captured once, then filtered per roughness with GGX importance sampling.
  capture: [SCREEN_VERTEX, `${GLSL_SKY}
uniform int uFace; in vec2 vNdc; out vec4 o;
vec3 faceRay(int f,vec2 p){ return normalize(f==0?vec3(1,-p.y,-p.x):f==1?vec3(-1,-p.y,p.x):f==2?vec3(p.x,1,p.y):f==3?vec3(p.x,-1,-p.y):f==4?vec3(p.x,-p.y,1):vec3(-p.x,-p.y,-1)); }
void main(){
  vec3 d=faceRay(uFace,vNdc), c=sky(vec3(d.xy,abs(d.z)));
  float a=atan(d.y,d.x)*13.; vec2 q=vec2(fract(a)-.5,(d.z-.02)*16.); float k=hash(vec2(floor(a),4.));
  c+=mix(vec3(1.,.58,.26),vec3(.7,.85,1.),step(.78,hash(vec2(floor(a),9.))))*pow(k,3.)*exp(-dot(q*vec2(1.,1.6),q)*26.)*1.3;
  c*=mix(.20,1.,smoothstep(-.12,.01,d.z));
  o=vec4(sqrt(min(c,vec3(1.))),1.);
}`],
  filter: [SCREEN_VERTEX, `uniform samplerCube uSource; uniform int uFace; uniform float uRough; in vec2 vNdc; out vec4 o;
vec3 faceRay(int f,vec2 p){ return normalize(f==0?vec3(1,-p.y,-p.x):f==1?vec3(-1,-p.y,p.x):f==2?vec3(p.x,1,p.y):f==3?vec3(p.x,-1,-p.y):f==4?vec3(p.x,-p.y,1):vec3(-p.x,-p.y,-1)); }
void main(){
  vec3 n=faceRay(uFace,vNdc), up=abs(n.z)<.9?vec3(0,0,1):vec3(1,0,0), t=normalize(cross(up,n)), b=cross(n,t), sum=vec3(0);
  float a=max(uRough*uRough,1e-3), total=0.;
  const int COUNT=64;
  for(int i=0;i<COUNT;i++){
    float u=(float(i)+.5)/float(COUNT), w=fract(float(i)*.61803399), c=sqrt((1.-u)/(1.+(a*a-1.)*u)), s=sqrt(1.-c*c);
    vec3 h=t*cos(w*2.*PI)*s+b*sin(w*2.*PI)*s+n*c, l=2.*dot(n,h)*h-n; float k=dot(n,l);
    if(k>0.){
      float q=(c*c*(a*a-1.)+1.), pdf=a*a/(PI*q*q)*.25;
      float lod=uRough==0.?0.:max(0.,.5*log2(6.*128.*128./(float(COUNT)*pdf*4.*PI))+.5);
      vec3 e=textureLod(uSource,l,lod).rgb; sum+=e*e*k; total+=k;
    }
  }
  o=vec4(sqrt(sum/max(total,1e-4)),1.);
}`],

  blur: [SCREEN_VERTEX, `uniform sampler2D uSource; in vec2 vNdc; out vec4 o;
void main(){
  vec2 p=vNdc*.5+.5, s=1./vec2(textureSize(uSource,0)); vec3 c=texture(uSource,p).rgb*4.;
  for(int i=0;i<4;i++){ vec2 q=vec2(i&1,i>>1)*2.-1.; c+=texture(uSource,p+q*s*1.5).rgb*2.+texture(uSource,p+vec2(q.x,0.)*s*3.*float(i<2)+vec2(0.,q.x)*s*3.*float(i>1)).rgb; }
  o=vec4(c/16.,1.);
}`],
  bloom: [SCREEN_VERTEX, `uniform sampler2D uNear,uMiddle,uWide; in vec2 vNdc; out vec4 o;
vec3 tent(sampler2D m,vec2 p){ vec2 s=1./vec2(textureSize(m,0)); vec3 c=texture(m,p).rgb*4.; for(int i=0;i<4;i++){ vec2 q=vec2(i&1,i>>1)*2.-1.; c+=texture(m,p+q*s).rgb+texture(m,p+(i<2?vec2(q.x,0.):vec2(0.,q.x))*s).rgb*2.; } return c/16.; }
void main(){
  vec2 p=vNdc*.5+.5; vec3 c=tent(uNear,p)*.16+tent(uMiddle,p)*.34+tent(uWide,p)*.50;
  c/=1.+.5*max(c.r,max(c.g,c.b)); o=vec4(pow(c,vec3(.72))*.62*uMode.x,0.);
}`],
};

// ---------------------------------------------------------------- Cinematic terminal: renderer

const ENV_SIZE = 128, ENV_LEVELS = 6;
const BOX_FLOATS = 12, TUBE_FLOATS = 11, LIGHT_FLOATS = 8;

/** Eye position and per-pixel rays of a camera matrix, with the clip-space depth scaled to metres. */
function cameraOf(matrix) {
  const row = (index) => [matrix[index], matrix[index + 4], matrix[index + 8]];
  const scale = 1 / Math.hypot(...row(3));
  const view = Array.from(matrix, (value) => value * scale);
  const [a, b, c] = [0, 1, 3].map((index) => row(index).map((value) => value * scale));
  const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const bc = cross(b, c), det = a[0] * bc[0] + a[1] * bc[1] + a[2] * bc[2];
  const rays = [bc, cross(c, a), cross(a, b)].map((column) => column.map((value) => value / det));
  const eye = [0, 1, 2].map((axis) => -(rays[0][axis] * view[12] + rays[1][axis] * view[13] + rays[2][axis] * view[15]));
  return { view, rays, eye };
}

/** GPU side of the terminal. It owns every object it creates and frees them all in `dispose`. Throws when WebGL 2 cannot run it. */
function createScene(gl, assets) {
  if (typeof WebGL2RenderingContext === "undefined" || !(gl instanceof WebGL2RenderingContext)) throw new Error("WebGL 2 is not available.");
  const tanks = assets.filter(({ kind }) => kind === "tank"), pipes = assets.filter(({ kind }) => kind === "pipe");
  const rows = [...tanks, ...pipes];
  const owned = [];
  const own = (type) => {
    const item = gl[`create${type}`]();
    owned.push([type, item]);
    return item;
  };
  const release = (type, item) => {
    gl[`delete${type}`](item);
    owned.splice(owned.findIndex(([, other]) => other === item), 1);
  };
  const dispose = () => {
    for (const [type, item] of owned.splice(0)) gl[`delete${type}`](item);
  };

  try {
    const common = glslCommon(tanks.length);
    const compiled = Object.entries(SHADERS).map(([name, sources]) => {
      const program = own("Program");
      const shaders = [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].map((type, index) => {
        const shader = gl.createShader(type);
        owned.push(["Shader", shader]);
        gl.shaderSource(shader, common + sources[index]);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        return shader;
      });
      gl.linkProgram(program);
      return { name, program, shaders };
    });
    // Status is read only after every program was submitted, so the driver can compile them in parallel.
    const programs = {};
    for (const { name, program, shaders } of compiled) {
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(`Shader "${name}": ${shaders.map((shader) => gl.getShaderInfoLog(shader)).join("")}${gl.getProgramInfoLog(program)}`);
      }
      shaders.forEach((shader) => release("Shader", shader));
      const uniforms = {};
      for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i += 1) {
        const { name: key } = gl.getActiveUniform(program, i);
        uniforms[key] = gl.getUniformLocation(program, key);
      }
      gl.useProgram(program);
      for (const [key, unit] of [["uEnv", 0], ["uPoints", 1], ["uSource", 0], ["uNear", 0], ["uMiddle", 1], ["uWide", 2]]) {
        if (uniforms[key]) gl.uniform1i(uniforms[key], unit);
      }
      const block = gl.getUniformBlockIndex(program, "Frame");
      if (block !== gl.INVALID_INDEX) gl.uniformBlockBinding(program, block, 0);
      programs[name] = { program, uniforms };
    }

    // ---- Geometry
    const upload = (data, target = gl.ARRAY_BUFFER) => {
      const buffer = own("Buffer");
      gl.bindBuffer(target, buffer);
      gl.bufferData(target, data, gl.STATIC_DRAW);
      return buffer;
    };
    /** `layout` lists the instance attributes as [location, size]. */
    const mesh = ({ vertices, size, indices, instances, layout = [], divisor = 1, extra }) => {
      const vao = own("VertexArray");
      gl.bindVertexArray(vao);
      const stride = (size + (extra ?? 0)) * 4;
      upload(new Float32Array(vertices));
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, size, gl.FLOAT, false, stride, 0);
      if (extra) {
        gl.enableVertexAttribArray(5);
        gl.vertexAttribPointer(5, extra, gl.FLOAT, false, stride, size * 4);
      }
      if (instances) {
        upload(new Float32Array(instances));
        const total = layout.reduce((sum, [, count]) => sum + count, 0);
        let offset = 0;
        for (const [location, count] of layout) {
          gl.enableVertexAttribArray(location);
          gl.vertexAttribPointer(location, count, gl.FLOAT, false, total * 4, offset * 4);
          gl.vertexAttribDivisor(location, divisor);
          offset += count;
        }
      }
      upload(new Uint16Array(indices), gl.ELEMENT_ARRAY_BUFFER);
      gl.bindVertexArray(null);
      return { vao, count: indices.length };
    };
    /** Grid of `columns` x `lines` quads over points made by `at(column, line)`. */
    const grid = (columns, lines, at) => {
      const vertices = [], indices = [];
      for (let line = 0; line <= lines; line += 1) for (let column = 0; column <= columns; column += 1) vertices.push(...at(column, line));
      for (let line = 0; line < lines; line += 1) {
        for (let column = 0; column < columns; column += 1) {
          const a = line * (columns + 1) + column, b = a + columns + 1;
          indices.push(a, a + 1, b, b, a + 1, b + 1);
        }
      }
      return { vertices, indices };
    };
    const SIDES = 96;
    const rim = (column, sides = SIDES) => [Math.cos((column / sides) * 2 * Math.PI), Math.sin((column / sides) * 2 * Math.PI)];
    const band = mesh({ ...grid(SIDES, 1, (column, line) => [...rim(column), line]), size: 3 });
    const disc = mesh({ ...grid(SIDES, 6, (column, line) => [...rim(column), line / 6]), size: 3 });
    // Capsule: two hemispherical caps joined by the pipe wall, so bends close without extra elbows.
    const caps = [[0, -1], [0, -0.7], [0, 0], [1, 0], [1, 0.7], [1, 1]];
    const parts = terminalParts(tanks, pipes);
    const tubes = mesh({
      ...grid(16, 5, (column, line) => [...caps[line], ...rim(column, 16)]), size: 4,
      instances: parts.tubes, layout: [[1, 3], [2, 3], [3, 4], [4, 1]],
    });
    const cube = { vertices: [], indices: [] };
    for (let axis = 0; axis < 3; axis += 1) {
      for (const side of [-1, 1]) {
        const first = cube.vertices.length / 6, normal = [0, 0, 0];
        normal[axis] = side;
        for (const [u, v] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          const corner = [0, 0, 0];
          corner[axis] = side;
          corner[(axis + 1) % 3] = u;
          corner[(axis + 2) % 3] = v;
          cube.vertices.push(...corner, ...normal);
        }
        cube.indices.push(first, first + 1, first + 2, first + 2, first + 1, first + 3);
      }
    }
    const boxes = (instances) => ({ ...mesh({ ...cube, size: 3, extra: 3, instances, layout: [[1, 3], [2, 3], [3, 2], [4, 4]] }), instances: instances.length / BOX_FLOATS });
    const site = boxes(parts.site), detail = [parts.detail, parts.fine].map(boxes), maritime = boxes(parts.maritime);
    const quad = { vertices: [-1, -1, 1, -1, -1, 1, 1, 1], indices: [0, 1, 2, 2, 1, 3] };
    const lights = (instances) => ({ ...mesh({ ...quad, size: 2, instances, layout: [[1, 4], [2, 4]], divisor: 2 }), instances: (instances.length / LIGHT_FLOATS) * 2 });
    const siteLights = lights(parts.siteLights), seaLights = lights(parts.seaLights);
    const screen = own("VertexArray");

    // ---- Textures and targets
    const halfFloat = Boolean(gl.getExtension("EXT_color_buffer_float") ?? gl.getExtension("EXT_color_buffer_half_float"));
    const [colorFormat, colorType] = halfFloat ? [gl.RGBA16F, gl.HALF_FLOAT] : [gl.RGBA8, gl.UNSIGNED_BYTE];
    const sampling = (target, filter) => {
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter === gl.NEAREST ? gl.NEAREST : gl.LINEAR);
      gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    };
    const use = (name, textures = []) => {
      gl.useProgram(programs[name].program);
      textures.forEach(([target, texture], unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(target, texture);
      });
      return programs[name].uniforms;
    };
    const drawScreen = () => {
      gl.bindVertexArray(screen);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    /** Captures the procedural sky and filters it into a roughness mip chain. Runs once per WebGL context. */
    function bakeEnvironment() {
      const cubeMap = (levels) => {
        const texture = own("Texture");
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_CUBE_MAP, texture);
        gl.texStorage2D(gl.TEXTURE_CUBE_MAP, levels, colorFormat, ENV_SIZE, ENV_SIZE);
        sampling(gl.TEXTURE_CUBE_MAP, gl.LINEAR_MIPMAP_LINEAR);
        return texture;
      };
      const source = cubeMap(ENV_LEVELS + 2), target = cubeMap(ENV_LEVELS), framebuffer = own("Framebuffer");
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      for (const capability of [gl.BLEND, gl.DEPTH_TEST, gl.CULL_FACE, gl.SCISSOR_TEST, gl.STENCIL_TEST]) gl.disable(capability);
      gl.colorMask(true, true, true, true);
      const faces = (texture, level, uniforms) => {
        gl.viewport(0, 0, ENV_SIZE >> level, ENV_SIZE >> level);
        for (let face = 0; face < 6; face += 1) {
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, texture, level);
          gl.uniform1i(uniforms.uFace, face);
          drawScreen();
        }
      };
      faces(source, 0, use("capture"));
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, source);
      gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
      const uniforms = use("filter", [[gl.TEXTURE_CUBE_MAP, source]]);
      for (let level = 0; level < ENV_LEVELS; level += 1) {
        gl.uniform1f(uniforms.uRough, level / (ENV_LEVELS - 1));
        faces(target, level, uniforms);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      release("Framebuffer", framebuffer);
      release("Texture", source);
      return target;
    }
    const frame = new Float32Array(40 + tanks.length * 12);
    const frameBuffer = own("Buffer");
    gl.bindBuffer(gl.UNIFORM_BUFFER, frameBuffer);
    gl.bufferData(gl.UNIFORM_BUFFER, frame.byteLength, gl.DYNAMIC_DRAW);
    // Every program declares the block, so it has to be bound before the first draw.
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, frameBuffer);
    const environment = bakeEnvironment();

    const columns = Math.max(...rows.map(({ points }) => points.length));
    const pointColors = new Uint8Array(columns * rows.length * 4);
    let pointsChanged = true;
    const pointTexture = own("Texture");
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, pointTexture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, columns, rows.length);
    sampling(gl.TEXTURE_2D, gl.NEAREST);

    let targets = null;
    function dropTargets() {
      if (!targets) return;
      for (const { texture, framebuffer } of targets.levels) {
        release("Texture", texture);
        release("Framebuffer", framebuffer);
      }
      release("Renderbuffer", targets.depth);
      targets = null;
    }
    /** Glow targets at a quarter, an eighth, and a sixteenth of the picture; replaced only when its size changes. */
    function glowTargets(width, height) {
      if (targets?.width === width && targets.height === height) return targets;
      dropTargets();
      const depth = own("Renderbuffer");
      const levels = [4, 8, 16].map((divider, index) => {
        const size = [Math.max(1, Math.ceil(width / divider)), Math.max(1, Math.ceil(height / divider))];
        const texture = own("Texture"), framebuffer = own("Framebuffer");
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, colorFormat, ...size);
        sampling(gl.TEXTURE_2D, gl.LINEAR);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        if (index === 0) {
          gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
          gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, ...size);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
        }
        return { texture, framebuffer, size };
      });
      targets = { width, height, depth, levels };
      return targets;
    }

    const lit = [[gl.TEXTURE_CUBE_MAP, environment], [gl.TEXTURE_2D, pointTexture]];
    const draw = (name, { vao, count }, instances, emissive) => {
      if (instances < 1) return;
      gl.uniform1i(use(name, lit).uEmissive, emissive);
      gl.bindVertexArray(vao);
      gl.drawElementsInstanced(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0, instances);
    };
    const drawLight = (satellite, emissive) => {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      draw("ring", band, tanks.length * 3, emissive);
      draw("light", siteLights, siteLights.instances, emissive);
      if (!satellite) draw("light", seaLights, seaLights.instances, emissive);
    };

    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0);

    return {
      tanks,
      dispose,
      /** `colorOf(asset, point)` gives `[r, g, b, emphasis]`, each from 0 to 255. */
      setPoints(assessments, colorOf) {
        for (const { asset, points } of assessments) {
          const row = rows.findIndex(({ id }) => id === asset.id);
          for (const point of points) pointColors.set(colorOf(point), (row * columns + point.index) * 4);
        }
        pointsChanged = true;
      },
      /** Uploads the camera and ring state, then draws the glow sources into their own small target. */
      prepare({ matrix, fov, width, height, ratio, time, presence, rings, quality, satellite, lossColors }) {
        const { view, rays, eye } = cameraOf(matrix);
        frame.set(view);
        rays.forEach((ray, index) => frame.set(ray, 16 + index * 4));
        frame.set([...eye, time, width, height, height / 2 / Math.tan(fov / 2), ratio, presence, Number(quality.trace), Number(satellite), Number(lossColors)], 28);
        tanks.forEach((asset, index) => {
          const { color, glow, depth, angle, phase } = rings[index], at = 40 + index * 4, step = tanks.length * 4;
          const level = glow * (1 + depth * 0.5 * Math.sin(phase * 2 * Math.PI));
          frame.set([...asset.at, asset.diameter / 2, asset.height], at);
          frame.set([...color.map((channel) => channel * level), depth], at + step);
          frame.set([angle, phase, roofKind(asset), Number(asset.insulated)], at + step * 2);
        });
        gl.bindBuffer(gl.UNIFORM_BUFFER, frameBuffer);
        gl.bufferSubData(gl.UNIFORM_BUFFER, 0, frame);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, frameBuffer);
        if (pointsChanged) {
          pointsChanged = false;
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, pointTexture);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, columns, rows.length, gl.RGBA, gl.UNSIGNED_BYTE, pointColors);
        }
        if (!quality.bloom) return dropTargets();

        const { levels } = glowTargets(width, height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, levels[0].framebuffer);
        gl.viewport(0, 0, ...levels[0].size);
        for (const capability of [gl.BLEND, gl.STENCIL_TEST, gl.SCISSOR_TEST, gl.CULL_FACE]) gl.disable(capability);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.depthRange(0, 1);
        gl.depthMask(true);
        gl.clearColor(0, 0, 0, 1);
        gl.clearDepth(1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        draw("shell", band, tanks.length, 1);
        draw("roof", disc, tanks.length, 1);
        draw("pipe", tubes, parts.tubes.length / TUBE_FLOATS, 1);
        drawLight(satellite, 1);
        gl.disable(gl.BLEND);
        gl.disable(gl.DEPTH_TEST);
        for (const index of [1, 2]) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, levels[index].framebuffer);
          gl.viewport(0, 0, ...levels[index].size);
          use("blur", [[gl.TEXTURE_2D, levels[index - 1].texture]]);
          drawScreen();
        }
        gl.bindVertexArray(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, width, height);
      },
      /** Draws into the map's own framebuffer; the map has already set the depth range it shares with its 3D layers. */
      render({ quality, satellite }) {
        gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, frameBuffer);
        gl.disable(gl.CULL_FACE);
        gl.disable(gl.DEPTH_TEST);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        use("backdrop", lit);
        drawScreen();
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(true);
        draw("shell", band, tanks.length, 0);
        draw("roof", disc, tanks.length, 0);
        draw("pipe", tubes, parts.tubes.length / TUBE_FLOATS, 0);
        draw("box", site, site.instances, 0);
        for (const tier of detail.slice(0, quality.detail)) draw("box", tier, tier.instances, 0);
        if (!satellite) draw("box", maritime, maritime.instances, 0);
        drawLight(satellite, 0);
        if (quality.bloom && targets) {
          gl.disable(gl.DEPTH_TEST);
          use("bloom", targets.levels.map(({ texture }) => [gl.TEXTURE_2D, texture]));
          drawScreen();
          gl.enable(gl.DEPTH_TEST);
        }
        gl.depthMask(true);
        gl.bindVertexArray(null);
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

const channels = (color) => (color.startsWith("#") ? [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)) : color.match(/\d+/g).map(Number));
const EMPHASIS = { healthy: 0, watch: 120, critical: 255 };
const pixelRatioOf = ({ scale, cap }) => Math.max(0.6, Math.min(window.devicePixelRatio || 1, cap) * scale);

/**
 * Creates the twin, or returns null when MapLibre or WebGL is unavailable. `quality` pins a level of `QUALITY`;
 * without it the level follows the measured frame time.
 */
export function createTwin({ container, overlay, attribution, assets, onSelect, onRegion, onHover, quality = null, orbitButton = document.getElementById("orbit-button") }) {
  if (typeof maplibregl === "undefined") return null;
  let map, pacer = createPacer(quality ?? undefined), basemap = "dark";
  try {
    map = new maplibregl.Map({
      container, style: STYLES.dark, center: toLngLat([20, 0]), zoom: 15.6, pitch: PITCH, bearing: HOME.wide.bearing, maxPitch: MAX_PITCH, maxZoom: MAX_ZOOM,
      attributionControl: false, canvasContextAttributes: { antialias: true }, pixelRatio: pixelRatioOf(QUALITY[pacer.level]),
      transformCameraUpdate: ({ center, zoom, pitch }) => (scenePresence({ zoom, longitude: center.lng, latitude: center.lat }) > 0
        ? { pitch: safePitch({ zoom, pitch, latitude: center.lat, height: container.clientHeight, fov: FIELD_OF_VIEW }) } : {}),
    });
    map.setVerticalFieldOfView(FIELD_OF_VIEW);
  } catch (error) {
    console.error("The 3D map could not start.", error);
    return null;
  }

  // The panels cover the map corners, so the map credits sit in their own element.
  const credits = new maplibregl.AttributionControl({ compact: false });
  attribution.append(credits.onAdd(map));

  let assessments = [], colorMode = "status", selected = null, padding = { top: 0, right: 0, bottom: 0, left: 0 };
  let tags = [], hotspots = [], photos = [], photoTags = [], stops = [], mission = null, matrix = null, flight = null, pulseFrame = null;
  const markers = new Map();

  // ---- Cinematic terminal: lifecycle, render loop, and adaptive quality
  const listeners = new AbortController(), { signal } = listeners;
  const stillness = matchMedia("(prefers-reduced-motion: reduce)");
  let scene = null, unsupported = false, lost = false, orbiting = false, loop = null, view = null;
  let time = 0, drawn = 0, ticked = 0, refreshMs = 34, measured = false;
  const rings = assets.filter(({ kind }) => kind === "tank").map(({ id }, index) => ({ id, color: [0, 0, 0], glow: 0, depth: 0, speed: 0, beat: 0, angle: index * 1.7, phase: index * 0.37, target: null }));
  // Plant metres to Web Mercator, kept in double precision until the camera matrix is applied.
  const [origin, east, north] = [[0, 0], [1000, 0], [0, 1000]].map((at) => maplibregl.MercatorCoordinate.fromLngLat(toLngLat(at)));
  const plantScale = [(east.x - origin.x) / 1000, (north.y - origin.y) / 1000, origin.meterInMercatorCoordinateUnits()];
  const plantMatrix = (main) => Array.from({ length: 16 }, (_, i) => (i < 12 ? main[i] * plantScale[i >> 2] : main[i - 12] * origin.x + main[i - 8] * origin.y + main[i]));
  const presence = () => {
    const { lng, lat } = map.getCenter();
    return scenePresence({ zoom: map.getZoom(), longitude: lng, latitude: lat });
  };
  /** The source is missing while the base map changes and after the WebGL context is lost. */
  const sourceOf = (id) => (lost ? undefined : map.getSource(id));

  function paintPoints() {
    scene?.setPoints(assessments, (point) => (colorMode === "loss"
      ? [...channels(wallLossColor((point.nominal - point.reading.thickness) / (point.nominal - point.minimum))), 255]
      : [...channels(COLORS[point.status]), EMPHASIS[point.status]]));
  }

  /** Moves every ring toward its assessed state. Angles and phases are integrated, so a change of speed never jumps. */
  function advanceRings(seconds) {
    const share = stillness.matches ? 1 : 1 - Math.exp(-seconds * 3.5);
    for (const ring of rings) {
      if (!ring.target) continue;
      for (const key of ["glow", "depth", "speed", "beat"]) ring[key] += (ring.target[key] - ring[key]) * share;
      ring.color = ring.color.map((channel, i) => channel + (ring.target.color[i] - channel) * share);
      ring.angle = (ring.angle + ring.speed * seconds) % (200 * Math.PI);
      ring.phase = (ring.phase + ring.beat * seconds) % 1;
    }
  }

  const terminalLayer = {
    id: "terminal", type: "custom", renderingMode: "3d",
    onAdd(_, gl) {
      if (scene || unsupported) return; // The same GPU objects serve every base map.
      try {
        scene = createScene(gl, assets);
        paintPoints();
      } catch (error) {
        unsupported = true;
        console.warn("The cinematic scene is unavailable; the simple plant model is shown.", error);
      }
      // Creating the scene changed WebGL state that the map keeps a copy of.
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      map.painter?.context?.setDirty?.();
    },
    prerender(gl, { defaultProjectionData, fov }) {
      const now = performance.now(), elapsed = now - drawn, shown = presence();
      drawn = now;
      view = null;
      if (!scene || shown <= 0) return;
      const seconds = stillness.matches ? 0 : Math.min(elapsed, 100) / 1000;
      time += seconds;
      advanceRings(seconds);
      if (loop !== null && measured && quality === null) {
        pacer = pace(pacer, elapsed, orbiting || map.isMoving() ? Math.max(MOVING_FRAME_MS, refreshMs) : Math.max(IDLE_FRAME_MS, refreshMs));
      }
      measured = loop !== null;
      const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
      view = {
        matrix: plantMatrix(defaultProjectionData.mainMatrix), fov, width, height, ratio: width / map.getCanvas().clientWidth, time, presence: shown, rings,
        quality: QUALITY[pacer.level], satellite: basemap === "satellite", lossColors: colorMode === "loss",
      };
      scene.prepare(view);
    },
    render() { if (view) scene?.render(view); },
  };

  function tick(now) {
    loop = null;
    if (!scene || lost || stillness.matches || document.hidden || presence() <= 0) return;
    loop = requestAnimationFrame(tick);
    if (ticked) refreshMs = Math.min(refreshMs, Math.max(6, now - ticked));
    const seconds = ticked ? Math.min(now - ticked, 100) / 1000 : 0;
    ticked = now;
    // Resizing clears the canvas, so the new size is drawn in the same frame.
    const ratio = pixelRatioOf(QUALITY[pacer.level]);
    if (Math.abs(map.getPixelRatio() - ratio) > 0.01) {
      map.setPixelRatio(ratio);
      map.redraw();
    }
    if (orbiting) map.jumpTo({ bearing: map.getBearing() + ORBIT_DEGREES_PER_SECOND * seconds });
    // The map repaints itself while it moves; otherwise the ambient motion needs only half the frames.
    else if (!map.isMoving() && now - drawn >= IDLE_FRAME_MS - refreshMs - 3) map.triggerRepaint();
  }
  function rest() {
    if (loop !== null) cancelAnimationFrame(loop);
    loop = null;
  }
  function wake() {
    if (loop !== null || !scene || lost || stillness.matches || document.hidden || presence() <= 0) return;
    ticked = 0;
    measured = false;
    loop = requestAnimationFrame(tick);
  }

  function setOrbit(next) {
    orbiting = next && Boolean(scene) && !stillness.matches;
    orbitButton?.setAttribute("aria-pressed", String(orbiting));
    if (orbiting) wake();
  }
  const showOrbitButton = () => { if (orbitButton) orbitButton.hidden = !scene || stillness.matches; };
  orbitButton?.addEventListener("click", () => {
    const next = !orbiting;
    if (next && presence() < 1) home();
    setOrbit(next);
  }, { signal });
  for (const type of ["pointerdown", "touchstart", "wheel", "keydown"]) {
    window.addEventListener(type, ({ target }) => {
      if (orbiting && !orbitButton?.contains(target)) setOrbit(false);
    }, { capture: true, passive: true, signal });
  }
  document.addEventListener("visibilitychange", () => (document.hidden ? rest() : wake()), { signal });
  stillness.addEventListener("change", () => {
    setOrbit(false);
    showOrbitButton();
    if (stillness.matches) rest(); else wake();
    if (!lost) map.triggerRepaint();
  }, { signal });
  map.on("webglcontextlost", () => {
    lost = true;
    rest();
    setOrbit(false);
    scene?.dispose();
    scene = view = matrix = null;
  });
  // The map restores its own layers but not custom ones, so the style is rebuilt from the start.
  map.on("webglcontextrestored", () => {
    lost = unsupported = false;
    map.setStyle(STYLES[basemap], { diff: false });
  });

  const addExtrusion = (id, source, paint = {}) => map.addLayer({
    id, type: "fill-extrusion", source,
    paint: {
      "fill-extrusion-color": ["get", "color"], "fill-extrusion-base": ["get", "base"], "fill-extrusion-height": ["get", "height"],
      "fill-extrusion-vertical-gradient": false, ...paint,
    },
  });

  // A custom layer is the only way to read the exact camera matrix, which places HTML labels at an altitude.
  const labelLayer = {
    id: "label-projection", type: "custom", renderingMode: "3d",
    render: (_, { defaultProjectionData }) => {
      matrix = defaultProjectionData.mainMatrix;
      placeLabels();
    },
  };

  function drawPlant() {
    if (map.getLayer("terminal") || map.getSource("courses")) return; // A restored style is replaced at once.
    map.addLayer(terminalLayer);
    showOrbitButton();
    const data = assetFeatures(assessments, colorMode);
    if (!scene) {
      map.addSource("ground", { type: "geojson", data: collection(groundFeatures()) });
      map.addSource("structure", { type: "geojson", data: collection(structureFeatures(assets)) });
      map.addLayer({ id: "ground", type: "fill", source: "ground", minzoom: 12, paint: { "fill-color": ["get", "color"], "fill-opacity": 0.82 } });
      addExtrusion("structure-3d", "structure");
    }
    map.addSource("courses", { type: "geojson", data: data.courses });
    map.addSource("pipes", { type: "geojson", data: data.pipes });
    map.addSource("patches", { type: "geojson", data: data.patches });
    map.addSource("photos", { type: "geojson", data: collection(photoFeatures(photos, assets)) });
    map.addSource("route", { type: "geojson", data: routeFeatures(mission) });
    map.addSource("radar", { type: "geojson", data: collection([]) });
    map.addSource("selection", { type: "geojson", data: selectionFeatures(selected) });

    addExtrusion("selection-3d", "selection");
    // Under the cinematic scene the simple tanks and pipes stay invisible and only answer clicks and hovers.
    const shown = scene ? { "fill-extrusion-opacity": 0 } : {};
    addExtrusion("pipes-3d", "pipes", shown);
    addExtrusion("shell-courses-3d", "courses", shown);
    addExtrusion("cui-patches-3d", "patches");
    addExtrusion("photo-plates-3d", "photos");
    addExtrusion("route-3d", "route");
    addExtrusion("radar-3d", "radar", { "fill-extrusion-opacity": 0.72 });
    map.addLayer(labelLayer);
    wake();
  }

  function refresh() {
    if (!sourceOf("courses")) return;
    const data = assetFeatures(assessments, colorMode);
    for (const id of ["courses", "pipes", "patches"]) sourceOf(id).setData(data[id]);
  }

  const showRadar = (data) => sourceOf("radar")?.setData(data);

  function pulse(asset, index, color) {
    cancelAnimationFrame(pulseFrame);
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    let drawn = -Infinity;
    const frame = (now) => {
      if (now - start >= PULSE_MS) return showRadar(collection([]));
      if (now - drawn >= (still ? 500 : PULSE_FRAME_MS)) {
        drawn = now;
        showRadar(radarFeatures(asset, index, color, still ? 0.7 : (now - start) / 1000));
      }
      pulseFrame = requestAnimationFrame(frame);
    };
    pulseFrame = requestAnimationFrame(frame);
  }

  function rebuildLabels() {
    const element = (className, text, asset, point) => {
      const button = document.createElement("button");
      button.type = "button";
      button.tabIndex = -1;
      button.className = className;
      button.textContent = text;
      button.addEventListener("click", () => onSelect(asset.id, point));
      return button;
    };
    tags = assessments.map(({ asset, status, governing }) => {
      const node = element(`map-tag is-${asset.kind}`, asset.tag, asset, governing.index);
      node.style.setProperty("--status", COLORS[status]);
      node.classList.toggle("is-selected", asset === selected);
      return { node, ...labelAnchor(asset) };
    });
    // `reaches` is set by the what-if simulator on walls that get to T-min before the job.
    hotspots = assessments.flatMap(({ asset, points }) => points.flatMap((point) => [
      point.reading.cui && { node: element("map-cui", "CUI", asset, point.index), ...cuiAnchor(asset, point.index) },
      Number.isFinite(point.reaches) && { node: element("map-cui is-breach", "≤ T-min", asset, point.index), ...photoAnchor(asset, point.index) },
    ].filter(Boolean)));
    photoTags = photos.map(({ assetId, point, color, grade, thumb, title }) => {
      const asset = assets.find((item) => item.id === assetId);
      const node = element("map-photo", `Ri ${grade}`, asset, point);
      node.title = title;
      node.style.setProperty("--grade", color);
      node.style.setProperty("--photo", `url("${thumb}")`);
      return { node, minZoom: PHOTO_MIN_ZOOM, ...photoAnchor(asset, point) };
    });
    stops = (mission?.stops ?? []).map(({ waypoint, asset }, order) => {
      const node = document.createElement("span");
      node.className = "map-stop";
      node.textContent = String(order + 1);
      const altitude = asset.kind === "tank" ? waypoint.z : asset.elevation + pipeWidth(asset);
      return { node, at: [waypoint.x, waypoint.y], altitude, behind: asset.kind === "tank" ? asset.at : null };
    });
    overlay.replaceChildren(...[...tags, ...hotspots, ...photoTags, ...stops].map(({ node }) => node));
    if (!lost) map.triggerRepaint();
  }

  /** Screen position of a plant point at an altitude. `depth` grows with the distance from the camera and is negative behind it. */
  function project(at, altitude) {
    const { clientWidth: width, clientHeight: height } = map.getCanvas();
    const { x, y, z } = maplibregl.MercatorCoordinate.fromLngLat(toLngLat(at), altitude);
    const clip = (row) => matrix[row] * x + matrix[row + 4] * y + matrix[row + 8] * z + matrix[row + 12];
    const depth = clip(3);
    return { left: (clip(0) / depth + 1) * 0.5 * width, top: (1 - clip(1) / depth) * 0.5 * height, depth };
  }

  /** Where on the clicked course or leg the click fell: the drawn spot nearest to it on the side facing the camera. */
  function spotAt({ assetId, point }, { x, y }) {
    if (!matrix) return undefined;
    const asset = assets.find(({ id }) => id === assetId);
    const candidates = [];
    if (asset.kind === "tank") {
      for (let step = 0; step <= 8; step += 1) {
        const height = (point + step / 8) * asset.courseHeight, centre = project(asset.at, height).depth;
        for (let azimuth = 0; azimuth < 360; azimuth += 1) {
          const { left, top, depth } = project(onCircle(asset.at, asset.diameter / 2, azimuth), height);
          if (depth < centre) candidates.push({ spot: { azimuth, height }, distance: Math.hypot(left - x, top - y) });
        }
      }
    } else {
      const [start, end] = [asset.path[point], asset.path[point + 1]];
      for (let step = 0; step <= 200; step += 1) {
        const share = step / 200;
        const { left, top } = project([0, 1].map((axis) => start[axis] + (end[axis] - start[axis]) * share), asset.elevation + pipeWidth(asset) / 2);
        candidates.push({ spot: { share }, distance: Math.hypot(left - x, top - y) });
      }
    }
    return candidates.reduce((nearest, item) => (item.distance < nearest.distance ? item : nearest)).spot;
  }

  function placeLabels() {
    const { clientWidth: width, clientHeight: height } = map.getCanvas();
    const zoom = map.getZoom();
    for (const { node, at, altitude, minZoom = LABEL_MIN_ZOOM, drop = 0, behind = null } of [...tags, ...hotspots, ...photoTags, ...stops]) {
      const { left, top, depth } = project(at, altitude);
      const visible = zoom >= minZoom && depth > 0 && left > -40 && left < width + 40 && top > 0 && top < height;
      node.hidden = !visible;
      if (behind) node.classList.toggle("is-behind", depth > project(behind, altitude).depth);
      if (visible) {
        node.style.transform = `translate(${left.toFixed(1)}px, ${(top + drop).toFixed(1)}px) translate(-50%, -50%)`;
        node.style.zIndex = String(Math.round(top));
      }
    }
  }

  for (const region of REGIONS) {
    const node = document.createElement("button");
    node.type = "button";
    node.className = "region-marker";
    node.addEventListener("click", (event) => { event.stopPropagation(); onRegion(region.id); });
    markers.set(region.id, node);
    new maplibregl.Marker({ element: node, anchor: region.anchor }).setLngLat(region.coordinates).addTo(map);
  }
  // Near the plant the view reaches the horizon, where pins of distant regions would float over the sea.
  const updateMarkers = () => {
    const near = map.getZoom() > 13, home = near && presence() > 0;
    for (const [id, marker] of markers) marker.hidden = home || (near && id === HOME_REGION);
  };

  function pick(point, tolerance) {
    if (lost) return null;
    const layers = CLICKABLE.filter((id) => map.getLayer(id));
    if (!layers.length) return null;
    const area = [[point.x - tolerance, point.y - tolerance], [point.x + tolerance, point.y + tolerance]];
    return map.queryRenderedFeatures(point, { layers })[0] ?? map.queryRenderedFeatures(area, { layers })[0] ?? null;
  }

  const visibleSize = () => ({
    width: Math.max(200, container.clientWidth - padding.left - padding.right),
    height: Math.max(200, container.clientHeight - padding.top - padding.bottom),
  });
  const zoomToShow = (metres) => {
    const scale = METRES_PER_PIXEL_Z0 * Math.cos((REGIONS[0].coordinates[1] * Math.PI) / 180);
    return Math.min(18.5, Math.log2((scale * visibleSize().width) / metres));
  };
  /** `route()` returns the target; it runs again if a panel opens or closes while the camera is moving. */
  const fly = (route) => {
    const current = { route };
    flight = current;
    setOrbit(false);
    map.flyTo({ pitch: PITCH, padding, duration: 1800, ...route() }, { flight: current });
  };
  const home = (options) => fly(() => {
    const { bearing, width, pitch } = container.clientHeight > container.clientWidth ? HOME.tall : HOME.wide;
    return { center: toLngLat([20, 0]), zoom: zoomToShow(width), bearing, pitch, ...options };
  });

  map.on("style.load", drawPlant);
  map.on("zoom", updateMarkers);
  map.on("moveend", updateMarkers);
  map.on("move", wake);
  map.on("moveend", (event) => { if (event.flight === flight) flight = null; });
  map.on("click", (event) => {
    onHover(null); // A tap also fires mousemove, but no mouseout follows it.
    const feature = pick(event.point, 8);
    if (feature) onSelect(feature.properties.assetId, feature.properties.point, spotAt(feature.properties, event.point));
  });
  map.on("mousemove", (event) => {
    const feature = pick(event.point, 2);
    map.getCanvas().style.cursor = feature ? "pointer" : "";
    onHover(feature ? { assetId: feature.properties.assetId, point: feature.properties.point, x: event.point.x, y: event.point.y } : null);
  });
  map.on("mouseout", () => onHover(null));
  updateMarkers();

  return {
    map,
    update(next, mode) {
      assessments = next;
      colorMode = mode;
      for (const ring of rings) ring.target = ringState(next.find(({ asset }) => asset.id === ring.id));
      paintPoints();
      refresh();
      rebuildLabels();
    },
    /** Pins the latest photo of each point: `{ assetId, point, grade, color, thumb, title }`. */
    setPhotos(next) {
      photos = next;
      sourceOf("photos")?.setData(collection(photoFeatures(photos, assets)));
      rebuildLabels();
    },
    /** Draws a robot mission from `planMission`, or removes it with null. */
    setMission(plan) {
      if (plan === mission) return;
      mission = plan;
      sourceOf("route")?.setData(routeFeatures(plan));
      rebuildLabels();
    },
    select(asset) {
      selected = asset;
      sourceOf("selection")?.setData(selectionFeatures(asset));
      rebuildLabels();
    },
    setPadding(next, animate = true) {
      padding = next;
      if (!animate) return;
      if (flight) fly(flight.route);
      else map.easeTo({ padding, duration: 500 });
    },
    setBasemap(name) {
      // A diffed style change keeps the old style and never fires style.load, so the plant would vanish.
      basemap = name;
      if (!lost) map.setStyle(STYLES[name], { diff: false });
    },
    setRegionLabel(id, { title, name, badge }) {
      const node = markers.get(id);
      node.title = title;
      node.setAttribute("aria-label", title);
      node.dataset.category = badge;
      node.replaceChildren(Object.assign(document.createElement("b"), { textContent: badge }), name);
    },
    home,
    pulse,
    focusAsset(asset) {
      const reach = asset.kind === "tank" ? asset.diameter * 3.4 : 400;
      fly(() => ({ center: toLngLat(centreOf(asset)), zoom: zoomToShow(reach), pitch: FOCUS_PITCH }));
    },
    focusRegion(id) {
      if (id === HOME_REGION) home();
      else fly(() => ({ center: REGIONS.find((region) => region.id === id).coordinates, zoom: REGION_ZOOM, duration: 2600 }));
    },
    focusOman() {
      // fitBounds adds its padding to the camera padding already in place, so the zoom is worked out here.
      const [southWest, northEast] = OMAN_BOUNDS.map((corner) => maplibregl.MercatorCoordinate.fromLngLat(corner));
      const spanX = northEast.x - southWest.x, spanY = southWest.y - northEast.y;
      const center = new maplibregl.MercatorCoordinate(southWest.x + spanX / 2, northEast.y + spanY / 2).toLngLat();
      fly(() => {
        const { width, height } = visibleSize();
        return { center, zoom: Math.log2(Math.min(width / spanX, height / spanY) / 512), pitch: 0, bearing: 0, duration: 2200 };
      });
    },
    zoomBy: (step) => map.easeTo({ zoom: map.getZoom() + step, duration: 250 }),
    faceNorth: () => map.easeTo({ bearing: 0, pitch: PITCH, duration: 500 }),
    /** Frees the GPU objects, listeners, and DOM nodes of the twin. It cannot be used afterwards. */
    destroy() {
      rest();
      cancelAnimationFrame(pulseFrame);
      listeners.abort();
      scene?.dispose();
      scene = view = null;
      lost = true;
      credits.onRemove();
      overlay.replaceChildren();
      map.remove();
    },
  };
}
