// MapLibre digital twin: base maps, plant geometry, labels, and camera. Uses the global `maplibregl` from the CDN.
import { COLORS } from "./engineering.js";
import { pipeLine, turn } from "./mission.js";
import { BUILDINGS, BUNDS, HOME_REGION, PLANT_PAD, REGIONS, toLngLat } from "./plant.js";

const PITCH = 60;
// Tall screens look along the plant, so its long side runs up the screen.
const HOME = { wide: { bearing: -20, width: 600 }, tall: { bearing: 68, width: 420 } };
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
  "sky-color": "#0a1a28", "horizon-color": "#28576a", "fog-color": "#0b1a26",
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

function selectionFeatures(asset) {
  if (!asset) return collection([]);
  if (asset.kind === "tank") {
    const radius = asset.diameter / 2;
    return collection([polygon([circle(asset.at, radius + 6), circle(asset.at, radius + 4).reverse()], {})]);
  }
  return collection(asset.path.slice(1).map((end, i) => polygon([strip(asset.path[i], end, pipeWidth(asset) + 5)], {})));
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

/** Creates the twin, or returns null when MapLibre or WebGL is unavailable. */
export function createTwin({ container, overlay, attribution, assets, onSelect, onRegion, onHover }) {
  if (typeof maplibregl === "undefined") return null;
  let map;
  try {
    map = new maplibregl.Map({
      container, style: STYLES.dark, center: toLngLat([20, 0]), zoom: 15.6, pitch: PITCH, bearing: HOME.wide.bearing, maxPitch: 75,
      attributionControl: false, canvasContextAttributes: { antialias: true },
    });
  } catch (error) {
    console.error("The 3D map could not start.", error);
    return null;
  }

  // The panels cover the map corners, so the map credits sit in their own element.
  attribution.append(new maplibregl.AttributionControl({ compact: false }).onAdd(map));

  let assessments = [], colorMode = "status", selected = null, padding = { top: 0, right: 0, bottom: 0, left: 0 };
  let tags = [], hotspots = [], photos = [], photoTags = [], stops = [], mission = null, matrix = null, flight = null, pulseFrame = null;
  const markers = new Map();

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
    const data = assetFeatures(assessments, colorMode);
    map.addSource("ground", { type: "geojson", data: collection(groundFeatures()) });
    map.addSource("structure", { type: "geojson", data: collection(structureFeatures(assets)) });
    map.addSource("courses", { type: "geojson", data: data.courses });
    map.addSource("pipes", { type: "geojson", data: data.pipes });
    map.addSource("patches", { type: "geojson", data: data.patches });
    map.addSource("photos", { type: "geojson", data: collection(photoFeatures(photos, assets)) });
    map.addSource("route", { type: "geojson", data: routeFeatures(mission) });
    map.addSource("radar", { type: "geojson", data: collection([]) });
    map.addSource("selection", { type: "geojson", data: selectionFeatures(selected) });

    map.addLayer({ id: "ground", type: "fill", source: "ground", minzoom: 12, paint: { "fill-color": ["get", "color"], "fill-opacity": 0.82 } });
    map.addLayer({ id: "selection", type: "fill", source: "selection", paint: { "fill-color": "#7df0dc", "fill-opacity": 0.9 } });
    addExtrusion("structure-3d", "structure");
    addExtrusion("pipes-3d", "pipes");
    addExtrusion("shell-courses-3d", "courses");
    addExtrusion("cui-patches-3d", "patches");
    addExtrusion("photo-plates-3d", "photos");
    addExtrusion("route-3d", "route");
    addExtrusion("radar-3d", "radar", { "fill-extrusion-opacity": 0.72 });
    map.addLayer(labelLayer);
  }

  function refresh() {
    if (!map.getSource("courses")) return;
    const data = assetFeatures(assessments, colorMode);
    for (const id of ["courses", "pipes", "patches"]) map.getSource(id).setData(data[id]);
  }

  // The source is missing for a moment while the base map changes; the next frame finds it again.
  const showRadar = (data) => map.getSource("radar")?.setData(data);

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
    map.triggerRepaint();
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
  const updateMarkers = () => { markers.get(HOME_REGION).hidden = map.getZoom() > 13; };

  function pick(point, tolerance) {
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
    map.flyTo({ pitch: PITCH, padding, duration: 1800, ...route() }, { flight: current });
  };
  const home = (options) => fly(() => {
    const { bearing, width } = container.clientHeight > container.clientWidth ? HOME.tall : HOME.wide;
    return { center: toLngLat([20, 0]), zoom: zoomToShow(width), bearing, ...options };
  });

  map.on("style.load", drawPlant);
  map.on("zoom", updateMarkers);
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
      refresh();
      rebuildLabels();
    },
    /** Pins the latest photo of each point: `{ assetId, point, grade, color, thumb, title }`. */
    setPhotos(next) {
      photos = next;
      map.getSource("photos")?.setData(collection(photoFeatures(photos, assets)));
      rebuildLabels();
    },
    /** Draws a robot mission from `planMission`, or removes it with null. */
    setMission(plan) {
      if (plan === mission) return;
      mission = plan;
      map.getSource("route")?.setData(routeFeatures(plan));
      rebuildLabels();
    },
    select(asset) {
      selected = asset;
      map.getSource("selection")?.setData(selectionFeatures(asset));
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
      map.setStyle(STYLES[name], { diff: false });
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
      fly(() => ({ center: toLngLat(centreOf(asset)), zoom: zoomToShow(reach) }));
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
  };
}
