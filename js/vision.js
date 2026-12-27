// Corrosion screening of a surface photo by colour and texture, reported on the ISO 4628-3 scale. Pure: pixels in, figures out.
// A fixed set of colour rules, not a trained model, so the same photo always gives the same grade.

/** Rusted area (%) at each ISO 4628-3 degree. Ri 5 has no upper limit here: anything above Ri 4 is Ri 5. */
export const RI_LIMITS = [0, 0.05, 0.5, 1, 8];
export const CORROSION_TYPES = ["none", "uniform", "pitting", "delamination"];
/** Longest side of the image that is analysed. */
export const ANALYSIS_SIZE = 640;

/** Below this share the coloured pixels are sensor noise. */
const NOISE_PERCENT = 0.01;
const MIN_SPOT_PIXELS = 4;
/** A spot larger than this share of the photo is a patch, not a pit. */
const PIT_MAX_SHARE = 0.004;
const FLAKE_MIN_SHARE = 0.003;

/** The grade whose rusted area is not exceeded, so a value between two pictures takes the worse one. */
export function riGrade(percent) {
  if (percent < NOISE_PERCENT) return 0;
  const grade = RI_LIMITS.findIndex((limit) => percent <= limit);
  return grade < 0 ? 5 : grade;
}

const LINEAR = Float32Array.from({ length: 256 }, (_, value) => {
  const channel = value / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
});
const cubeRoot = (value) => (value > 0.008856 ? Math.cbrt(value) : 7.787 * value + 16 / 116);

/** CIELAB planes (D65) of RGBA pixels. */
function toLab(data, count) {
  const L = new Float32Array(count), A = new Float32Array(count), B = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const r = LINEAR[data[i * 4]], g = LINEAR[data[i * 4 + 1]], b = LINEAR[data[i * 4 + 2]];
    const x = cubeRoot((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
    const y = cubeRoot(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const z = cubeRoot((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
    L[i] = 116 * y - 16;
    A[i] = 500 * (x - y);
    B[i] = 200 * (y - z);
  }
  return { L, A, B };
}

/** Iron oxides run from orange to dark brown. Red paint is redder, and sand, cream and yellow paint are less red. */
function isRust(l, a, b) {
  if (l < 7 || l > 70 || a < 8 || a > 44 || b < 5) return false;
  const hue = (Math.atan2(b, a) * 180) / Math.PI;
  return hue > 22 && hue < 74 && Math.hypot(a, b) > 13;
}

/** Labels 8-connected regions of `mask` and clears those under `minimum` pixels. */
function regionsOf(mask, width, height, minimum) {
  const seen = new Uint8Array(mask.length), stack = new Int32Array(mask.length), regions = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    let top = 0, size = 0;
    const pixels = [];
    let left = width, right = 0, low = height, high = 0;
    stack[top++] = start;
    seen[start] = 1;
    while (top) {
      const at = stack[--top], x = at % width, y = (at - x) / width;
      size += 1;
      pixels.push(at);
      left = Math.min(left, x); right = Math.max(right, x); low = Math.min(low, y); high = Math.max(high, y);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx, ny = y + dy, next = ny * width + nx;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height || seen[next] || !mask[next]) continue;
          seen[next] = 1;
          stack[top++] = next;
        }
      }
    }
    if (size < minimum) for (const at of pixels) mask[at] = 0;
    else regions.push({ size, pixels, long: Math.max(right - left, high - low) + 1, short: Math.min(right - left, high - low) + 1 });
  }
  return regions;
}

function solve3(m, v) {
  const det = (a) => a[0] * (a[4] * a[8] - a[5] * a[7]) - a[1] * (a[3] * a[8] - a[5] * a[6]) + a[2] * (a[3] * a[7] - a[4] * a[6]);
  const base = det(m);
  if (Math.abs(base) < 1e-6) return null;
  return [0, 1, 2].map((column) => det(m.map((value, i) => (i % 3 === column ? v[(i - column) / 3] : value))) / base);
}

/** Brightness of the sound coating as a plane across the photo, so uneven light is not taken for a defect. */
function coatingModel({ L, A, B }, rust, width, height) {
  const histogram = new Uint32Array(26);
  let count = 0;
  for (let i = 0; i < L.length; i += 1) if (!rust[i]) { histogram[Math.min(25, Math.floor(L[i] / 4))] += 1; count += 1; }
  if (count < L.length * 0.1) return null;
  const smooth = Array.from(histogram, (_, i) => (histogram[i - 1] ?? 0) + histogram[i] + (histogram[i + 1] ?? 0));
  let plane = [smooth.indexOf(Math.max(...smooth)) * 4 + 2, 0, 0];
  let a = 0, b = 0;
  for (const tolerance of [18, 12, 10]) {
    const m = new Array(9).fill(0), v = [0, 0, 0];
    let kept = 0;
    a = 0; b = 0;
    for (let i = 0; i < L.length; i += 3) {
      if (rust[i]) continue;
      const x = (i % width) / width - 0.5, y = Math.floor(i / width) / height - 0.5;
      if (Math.abs(L[i] - plane[0] - plane[1] * x - plane[2] * y) > tolerance) continue;
      const row = [1, x, y];
      for (let r = 0; r < 3; r += 1) { for (let c = 0; c < 3; c += 1) m[r * 3 + c] += row[r] * row[c]; v[r] += row[r] * L[i]; }
      a += A[i]; b += B[i]; kept += 1;
    }
    const next = kept > 50 && solve3(m, v);
    if (!next) return null;
    plane = next;
    a /= kept; b /= kept;
  }
  return { light: (x, y) => plane[0] + plane[1] * (x / width - 0.5) + plane[2] * (y / height - 0.5), a, b };
}

/**
 * Bare patches where the coating has come off: they differ from the sound coating, have a sharp edge, and touch rust.
 * A shadow or a stain fails the last two tests.
 */
function flakedAreas(lab, rust, width, height) {
  const flaked = new Uint8Array(rust.length);
  const coating = coatingModel(lab, rust, width, height);
  if (!coating) return flaked;
  const { L, A, B } = lab;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      if (!rust[i] && Math.hypot((L[i] - coating.light(x, y)) * 0.8, A[i] - coating.a, B[i] - coating.b) > 15) flaked[i] = 1;
    }
  }
  for (const { pixels, size } of regionsOf(flaked, width, height, Math.max(MIN_SPOT_PIXELS, Math.round(rust.length * FLAKE_MIN_SHARE)))) {
    let edge = 0, sharp = 0, touching = 0;
    for (const i of pixels) {
      const x = i % width, y = (i - x) / width;
      if (x < 3 || y < 3 || x >= width - 3 || y >= height - 3) continue;
      const near = [i - 1, i + 1, i - width, i + width];
      if (near.some((at) => rust[at])) { edge += 1; touching += 1; continue; }
      const side = near.findIndex((at) => !flaked[at]);
      if (side < 0) continue;
      edge += 1;
      const step = [-1, 1, -width, width][side] * 3;
      if (Math.hypot(L[i + step] - L[i - step], A[i + step] - A[i - step], B[i + step] - B[i - step]) > 13) sharp += 1;
    }
    if (!edge || touching / edge < 0.05 || (sharp + touching) / edge < 0.55 || size > rust.length * 0.8) for (const i of pixels) flaked[i] = 0;
  }
  return flaked;
}

function classifyType({ rust, flaked, spots, total }) {
  if (riGrade((100 * rust) / total) === 0 && !flaked) return "none";
  if (flaked / total >= 0.01 && flaked >= rust * 0.3) return "delamination";
  const pits = spots.filter(({ size, long, short }) => size <= total * PIT_MAX_SHARE && long <= short * 3.5);
  const pitted = pits.reduce((sum, { size }) => sum + size, 0);
  return pits.length >= 5 && pitted >= rust * 0.6 && rust / total <= 0.12 ? "pitting" : "uniform";
}

/** Problems with the photo that make the grade unreliable. */
function photoWarnings({ L }, width, height, rustShare) {
  let sum = 0, burnt = 0, detail = 0, checked = 0;
  for (let i = 0; i < L.length; i += 1) {
    sum += L[i];
    if (L[i] > 97) burnt += 1;
    const x = i % width;
    if (x > 0 && x < width - 1 && i >= width && i < L.length - width) {
      detail += (4 * L[i] - L[i - 1] - L[i + 1] - L[i - width] - L[i + width]) ** 2;
      checked += 1;
    }
  }
  return [
    sum / L.length < 16 && "dark",
    burnt / L.length > 0.3 && "bright",
    checked > 0 && detail / checked < 0.6 && "blurred",
    // Red-oxide primer and brown paint have the colour of rust.
    rustShare > 0.9 && "covered",
  ].filter(Boolean);
}

/**
 * Grades RGBA pixels. `area` is the rusted share and `flaking` the share where the coating is missing, both in percent.
 * As in ISO 4628-3, only rust sets the grade. `mask` marks each pixel as 0 sound, 1 rust or 2 missing coating.
 */
export function gradeSurface({ data, width, height }) {
  const total = width * height;
  const lab = toLab(data, total);
  const mask = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) if (isRust(lab.L[i], lab.A[i], lab.B[i])) mask[i] = 1;
  const spots = regionsOf(mask, width, height, MIN_SPOT_PIXELS);
  const rust = spots.reduce((sum, { size }) => sum + size, 0);
  const bare = flakedAreas(lab, mask, width, height);
  let flaked = 0;
  for (let i = 0; i < total; i += 1) if (bare[i]) { mask[i] = 2; flaked += 1; }
  const area = (100 * rust) / total;
  return {
    grade: riGrade(area), area, flaking: (100 * flaked) / total, spots: riGrade(area) ? spots.length : 0,
    type: classifyType({ rust, flaked, spots, total }), warnings: photoWarnings(lab, width, height, rust / total), mask,
  };
}

// ---------------------------------------------------------------- Sample photos

/** Deterministic noise in 0..1 with features about `scale` pixels wide. */
function noiseField(seed) {
  const corner = (x, y) => {
    let hash = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1274126177);
    hash = Math.imul(hash ^ (hash >>> 13), 1274126177);
    return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
  };
  const smooth = (value) => value * value * (3 - 2 * value);
  return (x, y, scale) => {
    const u = x / scale, v = y / scale, left = Math.floor(u), top = Math.floor(v), fx = smooth(u - left), fy = smooth(v - top);
    const mix = (row) => corner(left, row) * (1 - fx) + corner(left + 1, row) * fx;
    return mix(top) * (1 - fy) + mix(top + 1) * fy;
  };
}

export const SAMPLES = ["pitting", "uniform", "delamination"];

/** A drawn close-up of coated steel with one kind of damage, for trying the grader without a real photo. */
export function sampleSurface(kind, width = 640, height = 480) {
  const noise = noiseField(SAMPLES.indexOf(kind) + 11);
  const data = new Uint8ClampedArray(width * height * 4);
  const pits = Array.from({ length: 34 }, (_, i) => ({
    x: noise(i * 7 + 1, 3, 1) * width, y: noise(i * 7 + 2, 9, 1) * height, r: 3 + 6.5 * noise(i * 7 + 3, 5, 1) ** 2,
  }));
  const coating = { pitting: [198, 205, 206], uniform: [176, 186, 188], delamination: [186, 198, 204] }[kind];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const grain = noise(x, y, 1.6) - 0.5, broad = noise(x, y, 60);
      const light = 1.05 - 0.16 * (x / width) - 0.1 * (y / height) + grain * 0.05;
      let color = coating.map((channel) => channel * light);
      let rust = 0;
      if (kind === "pitting") {
        for (const pit of pits) {
          const distance = Math.hypot(x - pit.x, (y - pit.y) * 1.08) + (noise(x, y, 4) - 0.5) * 3;
          rust = Math.max(rust, Math.min(1, (pit.r - distance) / 1.6));
        }
      } else {
        const field = 0.55 * noise(x, y, 95) + 0.3 * noise(x, y, 34) + 0.15 * noise(x, y, 9);
        if (kind === "uniform") rust = (field - 0.53) * 14;
        else {
          const lifted = 0.62 * noise(x, y, 150) + 0.3 * noise(x, y, 46) + 0.08 * noise(x, y, 7);
          if (lifted > 0.6) color = [96, 101, 106].map((channel) => channel * (light + (noise(x, y, 5) - 0.5) * 0.12));
          if (lifted > 0.6) rust = (0.632 - lifted) * 60 * (noise(x, y, 26) > 0.36 ? 1 : 0) + (noise(x, y, 18) - 0.8) * 9;
          else if (lifted > 0.588) color = color.map((channel) => channel * 1.12);
        }
      }
      rust = Math.min(1, Math.max(0, rust));
      const depth = 0.72 + 0.5 * broad + grain * 0.35 - (kind === "pitting" ? 0.12 : 0);
      const oxide = [164, 84, 38].map((channel) => channel * depth);
      const at = (y * width + x) * 4;
      for (let i = 0; i < 3; i += 1) data[at + i] = color[i] * (1 - rust) + oxide[i] * rust;
      data[at + 3] = 255;
    }
  }
  return { data, width, height };
}
