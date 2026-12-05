// Colour schemes, interpolated in OKLab so lightness steps are even.
// Sequential: pale lavender -> dusty blue -> deep ink blue, light -> dark.
// Diverging: plum (below the midpoint) and terracotta (above), meeting in a warm off-white.

// lightness drops steadily, so neighbouring classes stay easy to tell apart
const SEQ = ["#eeedf6", "#d3d4ea", "#aab5d8", "#7d95c2", "#5674a8", "#3b5688", "#283c66", "#172542"];
const DIV_LOW = ["#dcd5e7", "#b2a4cc", "#8672ab", "#5d4b8a", "#3a2c62"];  // plum, near -> far
const DIV_HIGH = ["#f1d8c2", "#e2ac85", "#cb7d52", "#a6572f", "#723618"];  // terracotta
export const NEUTRAL = "#f1ece1";  // warm off-white: "around the midpoint", not "missing"

const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function toLab(h) {
  const [r, g, b] = hex2rgb(h).map(lin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function toHex([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return "#" + rgb.map((c) => Math.round(Math.min(1, Math.max(0, gam(c))) * 255).toString(16).padStart(2, "0")).join("");
}
function ramp(stops, t) { // t in [0,1]
  const labs = stops.map(toLab);
  const x = t * (labs.length - 1), i = Math.min(labs.length - 2, Math.floor(x)), f = x - i;
  return toHex(labs[i].map((v, j) => v + (labs[i + 1][j] - v) * f));
}

export function sequential(k) {
  if (k === 1) return [ramp(SEQ, 0.5)];
  // keep a little distance from both ends for small k
  const a = k <= 4 ? 0.06 : 0, b = k <= 4 ? 0.82 : 1;
  return Array.from({ length: k }, (_, i) => ramp(SEQ, a + ((b - a) * i) / (k - 1)));
}

// classes: [{lo, hi}], mid: midpoint value.
// Classes completely below -> low arm, completely above -> high arm, straddling -> neutral.
// Both arms use the same step size, so an asymmetric split keeps comparable lightness.
export function diverging(classes, mid) {
  const side = classes.map((c) => (c.hi <= mid ? -1 : c.lo >= mid ? 1 : 0));
  const nLow = side.filter((s) => s < 0).length, nHigh = side.filter((s) => s > 0).length;
  const steps = Math.max(nLow, nHigh, 1);
  // fewer steps -> stop earlier on the arm, so 2-3 steps are not extremely dark
  const end = steps <= 2 ? 0.6 : steps === 3 ? 0.78 : 1;
  const pos = (d) => (steps === 1 ? 0.35 : 0.1 + ((end - 0.1) * (d - 1)) / (steps - 1));
  return classes.map((c, i) => {
    if (side[i] === 0) return NEUTRAL;
    if (side[i] < 0) { const d = nLow - i; return ramp(DIV_LOW, pos(d)); }
    const d = i - (classes.length - nHigh) + 1; return ramp(DIV_HIGH, pos(d));
  });
}
