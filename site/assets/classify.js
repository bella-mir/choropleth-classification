// Classification methods for choropleth maps.
// Every function takes a sorted array of numbers and returns class objects
// { lo, hi, sd? } covering the data range; the lowest class includes `lo`,
// every other class is (lo, hi].

export function equalInterval(v, k) {
  const min = v[0], max = v[v.length - 1], w = (max - min) / k;
  return Array.from({ length: k }, (_, i) => ({
    lo: min + i * w,
    hi: i === k - 1 ? max : min + (i + 1) * w,
  }));
}

export function quantile(v, k) {
  const n = v.length, limits = [];
  for (let i = 1; i < k; i++) {
    // upper limit of class i = value at rank i*n/k
    limits.push(v[Math.max(0, Math.ceil((i * n) / k) - 1)]);
  }
  return fromLimits(v, uniq(limits));
}

// Exact natural breaks: minimise the sum of squared deviations within classes
// (Fisher 1958), dynamic programming over the sorted values.
export function jenks(v, k) {
  const n = v.length;
  k = Math.min(k, uniq(v).length);
  if (k < 2) return [{ lo: v[0], hi: v[n - 1] }];
  const s1 = new Float64Array(n + 1), s2 = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) { s1[i + 1] = s1[i] + v[i]; s2[i + 1] = s2[i] + v[i] * v[i]; }
  const ssd = (a, b) => { // values a..b-1
    const m = b - a, s = s1[b] - s1[a];
    return s2[b] - s2[a] - (s * s) / m;
  };
  // cost[c][j]: best cost for first j values in c+1 classes
  let prev = new Float64Array(n + 1);
  for (let j = 1; j <= n; j++) prev[j] = ssd(0, j);
  const back = [];
  for (let c = 1; c < k; c++) {
    const cur = new Float64Array(n + 1).fill(Infinity);
    const bk = new Int32Array(n + 1);
    // monotone split points: opt(j) <= opt(j+1); use that to prune
    let lo = c;
    for (let j = c + 1; j <= n; j++) {
      let best = Infinity, arg = -1;
      for (let i = lo; i < j; i++) {
        if (v[i - 1] === v[i]) continue; // keep equal values in the same class
        const cost = prev[i] + ssd(i, j);
        if (cost < best) { best = cost; arg = i; }
      }
      cur[j] = best; bk[j] = arg;
      if (arg >= 0) lo = arg;
    }
    back.push(bk); prev = cur;
  }
  const ends = [n];
  for (let c = k - 2; c >= 0; c--) ends.push(back[c][ends.at(-1)]);
  const upper = ends.reverse().map((end) => v[end - 1]);
  // The first class includes the minimum, even when it is also its upper bound.
  return upper.map((hi, i) => ({ lo: i === 0 ? v[0] : upper[i - 1], hi }));
}

// Standard deviation classes centred on the mean.
// step = 1 or 0.5 (in σ); `reach` = how many σ the closed classes extend.
export function stdDev(v, step) {
  const { mean, sd } = stats(v);
  const reach = step === 1 ? 3 : 2;         // 7 classes for 1 σ, 9 for ½ σ
  const half = step / 2;
  const centres = [];
  for (let c = -reach; c <= reach + 1e-9; c += step) centres.push(+c.toFixed(2));
  const min = v[0], max = v[v.length - 1];
  let classes = centres.map((c, i) => ({
    lo: i === 0 ? -Infinity : mean + (c - half) * sd,
    hi: i === centres.length - 1 ? Infinity : mean + (c + half) * sd,
    sd: c,
  }));
  // keep only classes that intersect the data range
  classes = classes.filter((c) => c.hi >= min && c.lo <= max);
  classes.forEach((c) => { c.openLo = c.lo === -Infinity; c.openHi = c.hi === Infinity; });
  classes[0].lo = Math.max(classes[0].lo, min);
  classes[classes.length - 1].hi = Math.min(classes[classes.length - 1].hi, max);
  return classes;
}

// User-defined limits (e.g. policy thresholds); limits outside the data range are ignored.
export function manual(v, limits) {
  return fromLimits(v, uniq(limits.filter(Number.isFinite)));
}

function fromLimits(v, limits) {
  const min = v[0], max = v[v.length - 1];
  const edges = [min, ...limits.filter((x) => x > min && x < max), max];
  const out = [];
  for (let i = 0; i < edges.length - 1; i++) out.push({ lo: edges[i], hi: edges[i + 1] });
  return out;
}

function uniq(a) { return [...new Set(a)].sort((x, y) => x - y); }

export function classOf(x, classes) {
  for (let i = 0; i < classes.length; i++) if (x <= classes[i].hi) return i;
  return classes.length - 1;
}

export function stats(v) {
  const n = v.length;
  const mean = v.reduce((a, b) => a + b, 0) / n;
  const m2 = v.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  const m3 = v.reduce((a, b) => a + (b - mean) ** 3, 0) / n;
  const sd = Math.sqrt(m2);
  const median = n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
  return { n, mean, sd, median, skew: m3 / sd ** 3, min: v[0], max: v[n - 1] };
}

// Goodness of variance fit (Jenks): 1 − SDCM / SDAM
export function gvf(v, classes) {
  const { mean } = stats(v);
  const sdam = v.reduce((a, b) => a + (b - mean) ** 2, 0);
  const groups = classes.map(() => []);
  v.forEach((x) => groups[classOf(x, classes)].push(x));
  let sdcm = 0;
  for (const g of groups) {
    if (!g.length) continue;
    const m = g.reduce((a, b) => a + b, 0) / g.length;
    sdcm += g.reduce((a, b) => a + (b - m) ** 2, 0);
  }
  return sdam ? 1 - sdcm / sdam : 1;
}
