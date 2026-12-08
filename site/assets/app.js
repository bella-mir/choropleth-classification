import * as C from "./classify.js?v=20261208";
import { sequential, diverging, paletteIds } from "./colors.js?v=20261206214000";

// ---------- configuration (not translated) ----------
const LANGS = ["en", "de", "ru"];
const LANG_NAMES = { en: "English", de: "Deutsch", ru: "Русский" }; // tooltips; the list shows EN / DE / RU
const METHODS = ["equal", "quantile", "jenks", "stddev", "manual"];
const K_METHODS = ["equal", "quantile", "jenks"];
// rec: the view the page opens with for this indicator (method, classes, scheme), chosen
// to suit the shape of its distribution; it is marked on the method buttons
const IND = {
  density:      { log: true,  midpoint: null, manual: [25, 50, 100, 300, 1000, 5000], rec: { m: "quantile", k: 5 } },
  growth:       { log: false, midpoint: 0,    lockDiverging: true, manual: [-10, -5, 0, 5, 10], rec: { m: "manual" } },
  migration:    { log: false, midpoint: 0,    lockDiverging: true, manual: [-5, 0, 5, 10, 20], rec: { m: "manual" } },
  age65:        { log: false, midpoint: null, manual: [15, 20, 25, 30], rec: { m: "stddev" } },
  unemployment: { log: false, midpoint: null, manual: [3, 5, 7.5, 10, 15], rec: { m: "jenks", k: 5 } },
  // scheme: default colour scheme; a midpoint makes diverging meaningful. Some
  // indicators with a meaningful zero midpoint also lock the scheme to diverging.
  gdp:          { log: true,  midpoint: 100,  manual: [50, 75, 100, 125, 150, 200], scheme: "seq", rec: { m: "manual", scheme: "div" } },
};
// until the reader picks a method or classes, switching the indicator shows its recommended view
function applyRec() {
  const r = IND[S.ind].rec;
  S.method = r.m; S.k = r.k ?? 5; S.scheme = r.scheme ?? null;
}
// bump when files change, so browsers never show stale translations or data
const VERSION = "20261208-2";
const EUROSTAT = (code) => `https://ec.europa.eu/eurostat/databrowser/view/${code}/default/table`;

// ---------- state ----------
const S = {
  lang: "en", ind: "density", method: "equal", k: 5, sdStep: 0.5,
  country: null,
  cmp: null,    // method of the second map, null = no comparison
  scheme: null, // null = indicator default
  palettes: { seq: null, div: null },
  manual: {},   // per indicator: array of limits
  log: null,    // null = indicator default
  touched: false, // the reader chose a method or classes: stop switching to each indicator's recommended view
  langSet: false, // the language was chosen (or given in the link), not taken from the system
};
let T = {};     // merged translations
let EN = {};
let GEO, DATA;
let CURS = [];  // computed state per visible map: [A] or [A, B]
let countryMenuOpen = false, countryQuery = "", paletteMenuOpen = false, paletteMenuScheme = null, paletteMenuFocusId = null;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const el = (tag, attrs = {}, ...kids) => {
  const svg = ["svg", "path", "g", "rect", "line", "text", "pattern", "defs", "title", "circle"].includes(tag);
  const e = svg ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k);
  return e;
};

// ---------- i18n ----------
function merge(a, b) {
  if (Array.isArray(a) || typeof a !== "object" || a === null) return b ?? a;
  const o = { ...a };
  for (const k of Object.keys(b || {})) o[k] = k in a ? merge(a[k], b[k]) : b[k];
  return o;
}
const t = (path, vars) => {
  let v = path.split(".").reduce((o, k) => (o == null ? o : o[k]), T);
  if (v == null) v = path;
  if (vars && typeof v === "string") v = v.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
  return v;
};
async function loadLang(lang) {
  if (!Object.keys(EN).length) EN = await (await fetch(`i18n/en.json?v=${VERSION}`)).json();
  let L = {};
  if (lang !== "en") {
    try { L = await (await fetch(`i18n/${lang}.json?v=${VERSION}`)).json(); } catch { L = {}; }
  }
  T = merge(EN, L);
  T.meta = { ...EN.meta, ...(L.meta || {}), lang };
  document.documentElement.lang = lang;
}
const nf = (d) => new Intl.NumberFormat(S.lang === "en" ? "en-GB" : S.lang, { maximumFractionDigits: d, minimumFractionDigits: 0 });
const fmt = (x, d) => nf(d).format(x).replace("-", "−");
// data values, class limits and statistics: whole numbers, with exactly d decimals when given
const num = (x, d = 0) => new Intl.NumberFormat(S.lang === "en" ? "en-GB" : S.lang, { minimumFractionDigits: d, maximumFractionDigits: d }).format(x).replace("-", "−");
// whole numbers, unless rounding would make two different class limits read the same
// (e.g. 1.2 and 1.4 per 1 000): then one, or if needed two, decimals for this map
function dec(cur) {
  if (cur._dec != null) return cur._dec;
  const lims = [...new Set(cur.classes.flatMap((c) => [c.lo, c.hi]))];
  cur._dec = [0, 1, 2].find((d) => new Set(lims.map((x) => x.toFixed(d))).size === lims.length) ?? 2;
  return cur._dec;
}
// "{n} classes" with the right plural form for the language (e.g. RU: 3 класса, 5 классов)
const classesN = (n) => {
  const forms = t("ui.classesN");
  const f = typeof forms === "string" ? forms : forms[new Intl.PluralRules(S.lang).select(n)] ?? forms.other;
  return f.replace("{n}", n);
};

// ---------- URL state ----------
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  // language: an explicit #lang=… wins; otherwise the first of the system's preferred
  // languages that the page has (e.g. de-AT -> de), otherwise English
  if (LANGS.includes(p.get("lang"))) { S.lang = p.get("lang"); S.langSet = true; }
  else {
    const prefs = (navigator.languages?.length ? navigator.languages : [navigator.language || "en"]).map((l) => l.slice(0, 2).toLowerCase());
    S.lang = prefs.find((l) => LANGS.includes(l)) || "en";
  }
  if (Object.hasOwn(IND, p.get("ind") ?? "")) S.ind = p.get("ind");
  // a link without a method opens the indicator's recommended view; what the link does say wins
  if (METHODS.includes(p.get("m"))) { S.method = p.get("m"); S.touched = true; }
  else applyRec();
  if (METHODS.includes(p.get("cmp"))) S.cmp = p.get("cmp");
  const k = +p.get("k"); if (k >= 3 && k <= 9) S.k = k;
  const sd = p.get("sd");
  if (sd === "1" || sd === "0.5") S.sdStep = Number(sd);
  if (["seq", "div"].includes(p.get("scheme"))) S.scheme = p.get("scheme");
  for (const scheme of ["seq", "div"]) {
    const palette = p.get(`p${scheme}`);
    if (paletteIds[scheme].includes(palette)) S.palettes[scheme] = palette;
  }
  if (IND[S.ind].lockDiverging) S.scheme = null;
  if (/^[A-Z]{2}$/.test(p.get("country") || "")) S.country = p.get("country");
  if (p.get("log") != null) S.log = p.get("log") === "1";
  const lim = (p.get("lim") || "").split("_").filter(Boolean).map(Number).filter(Number.isFinite);
  if (lim.length) S.manual[S.ind] = lim;
}
// phones show one map only (two side by side would be too small); a link with cmp= still
// opens the comparison on a larger screen
const PHONE = matchMedia("(max-width: 720px)");
const usedMethods = () => (S.cmp && !PHONE.matches ? [S.method, S.cmp] : [S.method]);
function writeHash() {
  // the language goes into the address only after it was chosen, so a shared link opens
  // in each reader's own language unless it says otherwise
  const p = new URLSearchParams(S.langSet ? { lang: S.lang } : {});
  p.set("ind", S.ind); p.set("m", S.method);
  if (S.cmp) p.set("cmp", S.cmp);
  if (S.country) p.set("country", S.country);
  const ms = usedMethods();
  if (ms.includes("stddev")) p.set("sd", S.sdStep);
  if (ms.some((m) => K_METHODS.includes(m))) p.set("k", S.k);
  if (S.scheme) p.set("scheme", S.scheme);
  for (const scheme of ["seq", "div"]) if (S.palettes[scheme]) p.set(`p${scheme}`, S.palettes[scheme]);
  if (S.log != null) p.set("log", S.log ? 1 : 0);
  if (ms.includes("manual") && S.manual[S.ind]) p.set("lim", S.manual[S.ind].join("_"));
  history.replaceState(null, "", "#" + p.toString());
}

// ---------- derived ----------
function compute(method) {
  const meta = DATA[S.ind], cfg = IND[S.ind];
  const allEntries = Object.entries(meta.values);
  const entries = S.country ? allEntries.filter(([id]) => GEO.names[id]?.[1] === S.country) : allEntries;
  if (!entries.length && S.country) { S.country = null; return compute(method); }
  const sorted = entries.map((e) => e[1]).sort((a, b) => a - b);
  const limits = S.manual[S.ind] ?? cfg.manual;
  let classes;
  switch (method) {
    case "equal": classes = C.equalInterval(sorted, S.k); break;
    case "quantile": classes = C.quantile(sorted, S.k); break;
    case "jenks": classes = C.jenks(sorted, S.k); break;
    case "stddev": classes = C.stdDev(sorted, S.sdStep); break;
    case "manual": classes = C.manual(sorted, limits); break;
  }
  const st = C.stats(sorted);
  let scheme = method === "stddev" ? "div" : S.scheme ?? cfg.scheme ?? (cfg.midpoint != null ? "div" : "seq");
  if (cfg.lockDiverging) scheme = "div";
  if (scheme === "div" && cfg.midpoint == null && method !== "stddev") scheme = "seq";
  const mid = method === "stddev" ? st.mean : cfg.midpoint;
  const colors = scheme === "seq"
    ? sequential(classes.length, S.palettes.seq || "blue")
    : diverging(classes, mid, S.palettes.div || "plumOrange");
  const counts = classes.map(() => 0);
  const cls = {};
  for (const [id, v] of allEntries) cls[id] = C.classOf(v, classes);
  for (const [id, v] of entries) counts[cls[id]]++;
  return { method, meta, cfg, sorted, classes, colors, counts, cls, st, scheme, mid, limits, gvf: C.gvf(sorted, classes) };
}

// ---------- maps ----------
// A "panel" is one map (main frame + outermost-region insets). Panel 0 is always
// shown; panel 1 appears in comparison mode. Both share one zoom/pan view.
const panels = [];
let view;

function buildPanel(root, index) {
  const [x0, y0, w, h] = GEO.frame;
  const P = {
    root, svg: $(".map", root), head: $(".panel-head", root), legend: $(".panel-legend .legend", root),
    paths: { n3: new Map(), n2: new Map() }, hovers: [], focusBorder: null, focusHalo: null,
  };
  P.svg.setAttribute("viewBox", `${x0} ${y0} ${w} ${h}`);
  P.svg.style.aspectRatio = `${w} / ${h}`;
  P.svg.append(el("path", { class: "bg", d: GEO.main.bg }));
  const addRegions = (svg, src) => {
    for (const lvl of ["n3", "n2"]) {
      const g = el("g", { class: `regions ${lvl}` });
      for (const [id, d] of Object.entries(src[lvl])) {
        const p = el("path", { d, "data-id": id });
        (P.paths[lvl].get(id) || P.paths[lvl].set(id, []).get(id)).push(p);
        g.append(p);
      }
      svg.append(g);
    }
    const hp = el("path", { class: "hover" });
    P.hovers.push({ svg, path: hp });
    return hp;
  };
  const mainHover = addRegions(P.svg, GEO.main);
  P.focusHalo = el("path", { class: "focus-halo", "aria-hidden": "true" });
  P.focusBorder = el("path", { class: "focus-border", "aria-hidden": "true" });
  P.svg.append(el("path", { class: "borders", d: GEO.main.borders }), P.focusHalo, P.focusBorder, mainHover);

  const box = $(".insets", root);
  for (const ins of GEO.insets) {
    const svg = el("svg", { viewBox: "0 0 100 100", class: "inset", "aria-label": ins.label });
    svg.append(el("path", { class: "bg", d: ins.bg }));
    svg.append(addRegions(svg, ins));
    box.append(el("figure", {}, svg, el("figcaption", { text: ins.label })));
  }
  setupInteraction(P);
  setupZoom(P);
  return P;
}

function buildMaps() {
  const [x0, y0, w, h] = GEO.frame;
  view = { x: x0, y: y0, w, h };
  // one shared hatch pattern for "no data" (kept outside the panels so hiding a panel never breaks it)
  document.body.append(el("svg", { width: 0, height: 0, style: "position:absolute", "aria-hidden": "true" },
    el("defs", {}, el("pattern", { id: "hatch", width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" },
      el("rect", { width: 6, height: 6, fill: "var(--nodata)" }),
      el("line", { x1: 0, y1: 0, x2: 0, y2: 6, stroke: "var(--nodata-line)", "stroke-width": 1.6 })))));
  $$(".panel").forEach((root, i) => panels.push(buildPanel(root, i)));
  setupZoomButtons();
  document.addEventListener("click", (e) => {
    if (!e.target.closest?.("#country-tool")) {
      countryMenuOpen = false;
      const menu = $("#country-menu"), button = $("#country-open");
      if (menu) menu.hidden = true;
      if (button) button.setAttribute("aria-expanded", "false");
    }
    if (!e.target.closest?.(".scheme-choice") && !e.target.closest?.(".palette-picker")) closePaletteMenus();
    if (!e.target.closest?.(".panel")) { pinned = null; hideTip(); }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const countryUiWasOpen = countryMenuOpen;
      countryMenuOpen = false;
      const menu = $("#country-menu"), button = $("#country-open");
      if (menu) menu.hidden = true;
      if (button) {
        button.setAttribute("aria-expanded", "false");
        if (countryUiWasOpen) button.focus();
      }
      const paletteWasOpen = paletteMenuOpen, paletteFocusId = paletteMenuFocusId;
      closePaletteMenus();
      if (paletteWasOpen) document.getElementById(paletteFocusId)?.focus();
      pinned = null; hideTip();
    }
  });
}

function paint(P, cur) {
  const lvl = cur.meta.level === 2 ? "n2" : "n3";
  document.body.dataset.level = lvl;
  P.svg.setAttribute("aria-label", S.country
    ? t("ui.countryMapLabel", { country: countryName(S.country) })
    : t("ui.mapLabel"));
  P.root.classList.toggle("country-focus", Boolean(S.country));
  const countryBorder = S.country ? GEO.main.countryBorders?.[S.country] || "" : "";
  P.focusHalo.setAttribute("d", countryBorder);
  P.focusBorder.setAttribute("d", countryBorder);
  for (const [id, ps] of P.paths[lvl]) {
    const c = cur.cls[id];
    const fill = c == null ? "url(#hatch)" : cur.colors[c];
    for (const p of ps) {
      p.style.fill = fill;
      p.dataset.c = c ?? "x";
      p.classList.toggle("outside-country", Boolean(S.country) && GEO.names[id]?.[1] !== S.country);
    }
  }
}

function countryName(code) {
  if (code === "XK") return S.lang === "ru" ? "Косово" : "Kosovo";
  const iso = code === "EL" ? "GR" : code === "UK" ? "GB" : code;
  try { return new Intl.DisplayNames([S.lang], { type: "region" }).of(iso) || code; }
  catch { return code; }
}

function renderCountryTool() {
  const open = $("#country-open"), clear = $("#country-clear"), menu = $("#country-menu");
  const options = $("#country-options"), search = $("#country-search");
  open.classList.toggle("country-unselected", !S.country);
  open.setAttribute("aria-expanded", String(countryMenuOpen));
  open.title = t("ui.chooseCountry");
  open.setAttribute("aria-label", S.country ? `${t("ui.chooseCountry")}: ${countryName(S.country)}` : t("ui.chooseCountry"));
  $("#country-current").textContent = S.country ? countryName(S.country) : t("ui.chooseCountry");
  clear.hidden = !S.country;
  clear.title = t("ui.showEurope");
  menu.hidden = !countryMenuOpen;
  search.placeholder = t("ui.searchCountry");
  const countryCodes = [...new Set(Object.values(GEO.names).map(([, code]) => code))]
    .sort((a, b) => countryName(a).localeCompare(countryName(b), S.lang));
  options.replaceChildren(
    el("button", {
      type: "button", id: "country-europe-option", class: "country-option country-option-europe",
      role: "option", "aria-selected": !S.country, text: t("ui.showEurope"), onclick: clearCountry,
    }),
    ...countryCodes.map((code) => el("button", {
      type: "button", class: "country-option", role: "option", "aria-selected": code === S.country,
      text: countryName(code), onclick: () => selectCountry(code),
    })));
  search.value = countryQuery;
  filterCountryOptions();
  open.onclick = () => {
    countryMenuOpen = !countryMenuOpen;
    menu.hidden = !countryMenuOpen;
    open.setAttribute("aria-expanded", String(countryMenuOpen));
    if (countryMenuOpen) { search.focus(); search.select(); }
  };
  clear.onclick = clearCountry;
  search.oninput = () => { countryQuery = search.value; filterCountryOptions(); };
}

function filterCountryOptions() {
  const query = countryQuery.trim().toLocaleLowerCase(S.lang);
  $$(".country-option:not(.country-option-europe)").forEach((button) => {
    button.hidden = !button.textContent.toLocaleLowerCase(S.lang).includes(query);
  });
}

function selectCountry(code) {
  if (!code) return;
  S.country = code;
  countryMenuOpen = false; countryQuery = "";
  update();
  focusCountry(code);
}

function clearCountry() {
  S.country = null; countryMenuOpen = false; countryQuery = "";
  update();
  setView({ x: GEO.frame[0], y: GEO.frame[1], w: GEO.frame[2], h: GEO.frame[3] });
}

function focusCountry(code) {
  const P = panels[0];
  if (!P || !code) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const paths of Object.values(P.paths)) for (const [id, list] of paths) {
    if (GEO.names[id]?.[1] !== code) continue;
    for (const path of list) {
      if (path.ownerSVGElement !== P.svg) continue;
      const b = path.getBBox();
      x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height);
    }
  }
  if (!Number.isFinite(x0)) return;
  const [, , fw, fh] = GEO.frame;
  const w = Math.max(x1 - x0, (y1 - y0) * fw / fh) * 1.14;
  setView({ x: (x0 + x1 - w) / 2, y: (y0 + y1 - w * fh / fw) / 2, w });
}

// ---------- tooltip / hover ----------
const tip = () => $("#tooltip");
let pinned = null;
const level = () => (CURS[0].meta.level === 2 ? "n2" : "n3");

function showTip(id, x, y) {
  const a = CURS[0];
  const name = (GEO.names[id]?.[0] || id).trim();
  const cntr = GEO.names[id]?.[1] || "";
  const v = a.meta.values[id];
  const ind = t(`indicators.${S.ind}`);
  const two = CURS.length > 1;
  const tt = tip();
  tt.replaceChildren(...[
    el("div", { class: "tt-name", text: name }),
    el("div", { class: "tt-code", text: `${id} · ${cntr}` }),
    v == null ? el("div", { class: "tt-val muted", text: t("ui.noData") })
      : el("div", { class: "tt-val" },
        two ? null : el("span", { class: "sw", style: `background:${a.colors[a.cls[id]]}` }),
        el("b", { text: num(v, dec(a)) }), ` ${ind.unitShort}`),
    ...(two && v != null ? CURS.map((cur, i) => {
      const c = cur.classes[cur.cls[id]];
      return el("div", { class: "tt-cls" },
        el("span", { class: "badge", text: "AB"[i] }),
        el("span", { class: "sw", style: `background:${cur.colors[cur.cls[id]]}` }),
        `${t(`methods.${cur.method}.short`)}: ${classLabel(c, cur)}`);
    }) : []),
    a.meta.fallbackYears[id] ? el("div", { class: "tt-note", text: t("ui.fallbackYear", { y: a.meta.fallbackYears[id] }) }) : null,
  ].filter(Boolean));
  tt.hidden = false;
  const r = tt.getBoundingClientRect();
  const W = window.innerWidth, H = window.innerHeight;
  let left = x + 14, top = y + 14;
  if (left + r.width > W - 8) left = x - r.width - 14;
  if (top + r.height > H - 8) top = y - r.height - 14;
  tt.style.left = Math.max(8, left) + "px";
  tt.style.top = Math.max(8, top) + "px";
  // outline the region in every visible map and inset
  for (const P of panels) {
    const ps = P.paths[level()].get(id) || [];
    for (const h of P.hovers) {
      const own = ps.find((p) => p.ownerSVGElement === h.svg);
      h.path.setAttribute("d", own ? own.getAttribute("d") : "");
    }
  }
  highlightLegends(CURS.map((cur) => cur.cls[id]));
}
function hideTip() {
  tip().hidden = true;
  for (const P of panels) for (const h of P.hovers) h.path.setAttribute("d", "");
  highlightLegends([]);
}
function setupInteraction(P) {
  const area = P.root;
  area.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || dragging || pinned) return;
    const id = e.target?.dataset?.id;
    if (id) showTip(id, e.clientX, e.clientY); else hideTip();
  });
  area.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse" && !pinned) hideTip(); });
  area.addEventListener("click", (e) => {
    if (moved) return;
    const id = e.target?.dataset?.id;
    if (id && pinned !== id) { pinned = id; showTip(id, e.clientX, e.clientY); }
    else { pinned = null; hideTip(); }
  });
}

// ---------- zoom & pan (shared by both maps) ----------
let dragging = false, moved = false;
const ptrs = new Map();
let gesture = null;

function setView(v) {
  const [x0, y0, W, H] = GEO.frame;
  v.w = Math.min(W, Math.max(W / 12, v.w)); v.h = v.w * (H / W);
  v.x = Math.min(x0 + W - v.w, Math.max(x0, v.x));
  v.y = Math.min(y0 + H - v.h, Math.max(y0, v.y));
  view = v;
  const zoomed = v.w < W - 1;
  for (const P of panels) {
    P.svg.setAttribute("viewBox", `${v.x} ${v.y} ${v.w} ${v.h}`);
    P.svg.classList.toggle("zoomed", zoomed);
  }
  $("#zoom-reset").disabled = !zoomed;
  updateScale();
}
// scale bar: the map is in km (EPSG:3035); 500 km, or a shorter round distance when zoomed in
function updateScale() {
  if (!view) return;
  for (const P of panels) {
    const px = P.svg.getBoundingClientRect().width;
    if (!px) continue;
    const ppk = px / view.w; // pixels per km
    const km = [500, 250, 100, 50, 25, 10].find((n) => n * ppk <= 160) ?? 10;
    const bar = $(".scalebar", P.root);
    $("i", bar).style.width = `${Math.round(km * ppk)}px`;
    $("span", bar).textContent = `${fmt(km, 0)} km`;
    // keep it on the map itself, above the caption under the map
    bar.style.bottom = `${Math.max(0, $(".map-area", P.root).getBoundingClientRect().bottom - P.svg.getBoundingClientRect().bottom) + 10}px`;
  }
}
function zoomAt(factor, cx, cy) { // cx, cy in svg units
  setView({ x: cx - (cx - view.x) / factor, y: cy - (cy - view.y) / factor, w: view.w / factor, h: view.h / factor });
}
// screen → map units for an svg with preserveAspectRatio xMidYMid meet
function frameOf(svg, v) {
  const r = svg.getBoundingClientRect();
  const s = Math.min(r.width / v.w, r.height / v.h);
  return { s, ox: r.left + (r.width - v.w * s) / 2, oy: r.top + (r.height - v.h * s) / 2 };
}
function setupZoom(P) {
  const svg = P.svg;
  svg.addEventListener("wheel", (e) => {
    // Ctrl/⌘ + wheel or a trackpad pinch zooms the map.
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const f = frameOf(svg, view);
    zoomAt(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.002)), view.x + (e.clientX - f.ox) / f.s, view.y + (e.clientY - f.oy) / f.s);
  }, { passive: false });
  svg.addEventListener("pointerdown", (e) => {
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    moved = false;
    if (ptrs.size === 1 && (e.pointerType === "mouse" || svg.classList.contains("zoomed"))) {
      gesture = { svg, mode: "pan", p: [e.clientX, e.clientY], v: { ...view } };
    }
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      gesture = { svg, mode: "pinch", d: Math.hypot(a[0] - b[0], a[1] - b[1]), c: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], v: { ...view } };
    }
  });
}
function setupZoomButtons() {
  window.addEventListener("pointermove", (e) => {
    if (!ptrs.has(e.pointerId) || !gesture) return;
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    const g = gesture;
    const { s, ox, oy } = frameOf(g.svg, g.v);
    if (g.mode === "pan" && ptrs.size === 1) {
      const dx = e.clientX - g.p[0], dy = e.clientY - g.p[1];
      if (Math.hypot(dx, dy) > 4) { moved = true; dragging = true; if (!pinned) hideTip(); }
      if (moved) setView({ ...g.v, x: g.v.x - dx / s, y: g.v.y - dy / s });
    } else if (g.mode === "pinch" && ptrs.size === 2) {
      moved = true; dragging = true;
      const [a, b] = [...ptrs.values()];
      const f = Math.hypot(a[0] - b[0], a[1] - b[1]) / g.d;
      const cx = g.v.x + (g.c[0] - ox) / s, cy = g.v.y + (g.c[1] - oy) / s;
      const c2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const w = g.v.w / f;
      setView({ x: cx - (c2[0] - ox) / (s * f), y: cy - (c2[1] - oy) / (s * f), w, h: w });
    }
  });
  const end = (e) => {
    ptrs.delete(e.pointerId);
    if (ptrs.size === 0) { gesture = null; setTimeout(() => { dragging = false; }, 0); }
    else if (ptrs.size === 1 && gesture?.mode === "pinch") {
      gesture = { svg: gesture.svg, mode: "pan", p: [...ptrs.values()][0], v: { ...view } };
    }
  };
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
  $("#zoom-in").onclick = () => zoomAt(1.6, view.x + view.w / 2, view.y + view.h / 2);
  $("#zoom-out").onclick = () => zoomAt(1 / 1.6, view.x + view.w / 2, view.y + view.h / 2);
  $("#zoom-reset").onclick = () => {
    if (S.country) { clearCountry(); return; }
    setView({ x: GEO.frame[0], y: GEO.frame[1], w: GEO.frame[2], h: GEO.frame[3] });
  };
  $("#zoom-reset").disabled = true;
}

// ---------- controls ----------
function segmented(container, items, active, onPick, labelOf) {
  container.replaceChildren(...items.map((id) =>
    el("button", {
      type: "button", class: "seg", "aria-pressed": id === active ? "true" : "false",
      onclick: () => onPick(id),
    }, labelOf(id))));
}
const ctlBlock = (label, cls, ...kids) => el("div", { class: `ctl ${cls}` }, el("span", { class: "ctl-label", text: label }), ...kids);

function closePaletteMenus() {
  paletteMenuOpen = false;
  paletteMenuScheme = null;
  ["#palette-menu", "#palette-menu-seq", "#palette-menu-div"].forEach((selector) => { const menu = $(selector); if (menu) menu.hidden = true; });
  ["#palette-toggle", "#palette-toggle-seq", "#palette-toggle-div"].forEach((selector) => { const button = $(selector); if (button) button.setAttribute("aria-expanded", "false"); });
}

function togglePaletteMenu(scheme, focusId, menu, button) {
  const wasOpen = paletteMenuOpen && paletteMenuScheme === scheme && !menu.hidden;
  closePaletteMenus();
  if (!wasOpen) {
    paletteMenuOpen = true;
    paletteMenuScheme = scheme;
    paletteMenuFocusId = focusId;
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
  }
}

function paletteOptions(scheme, current) {
  const five = [0, 1, 2, 3, 4].map((i) => ({ lo: i, hi: i + 1 }));
  const colors = (id) => scheme === "seq" ? sequential(5, id) : diverging(five, 2.5, id);
  const swatch = (id) => el("span", { class: "palette-ramp", "aria-hidden": "true" }, colors(id).map((c) => el("i", { style: `background:${c}` })));
  return paletteIds[scheme].map((id) => el("button", {
    type: "button", class: "palette-option", role: "option", "aria-selected": id === current ? "true" : "false",
    onclick: () => { S.palettes[scheme] = id; closePaletteMenus(); update(); },
  }, el("span", { text: t(`ui.paletteNames.${id}`) }), swatch(id)));
}

function renderPalettePicker(scheme, disabled = false) {
  const menu = $("#palette-menu"), toggle = $("#palette-toggle");
  const five = [0, 1, 2, 3, 4].map((i) => ({ lo: i, hi: i + 1 }));
  const colors = (id) => scheme === "seq" ? sequential(5, id) : diverging(five, 2.5, id);
  const defaultId = scheme === "seq" ? "blue" : "plumOrange";
  const current = S.palettes[scheme] || defaultId;
  $("#palette-current").replaceChildren(...colors(current).map((c) => el("i", { style: `background:${c}` })));
  toggle.setAttribute("aria-label", `${t("ui.palette")}: ${t(`ui.paletteNames.${current}`)}`);
  toggle.disabled = disabled;
  toggle.setAttribute("aria-expanded", String(paletteMenuOpen && paletteMenuScheme === scheme));
  menu.hidden = !(paletteMenuOpen && paletteMenuScheme === scheme);
  menu.replaceChildren(...paletteOptions(scheme, current));
  toggle.onclick = () => togglePaletteMenu(scheme, "palette-toggle", menu, toggle);
}

function renderControls(cur) {
  renderCountryTool();

  const sel = $("#ind-select");
  sel.replaceChildren(...Object.keys(IND).map((id) => el("option", { value: id, selected: id === S.ind, text: t(`indicators.${id}.short`) })));
  sel.onchange = () => { S.ind = sel.value; S.log = null; S.scheme = null; if (!S.touched) applyRec(); update(); };
  segmented($("#method-buttons"), METHODS, S.method, (id) => { S.method = id; S.touched = true; update(); }, (id) => t(`methods.${id}.short`));
  const msel = $("#method-select"), recM = IND[S.ind].rec.m;
  msel.replaceChildren(...METHODS.map((id) => el("option", { value: id, selected: id === S.method, text: t(`methods.${id}.short`) + (id === recM ? "  •" : ""), title: id === recM ? t("ui.recommended") : null })));
  msel.onchange = () => { S.method = msel.value; S.touched = true; update(); };
  if (PHONE.matches) fitSelect(msel);
  const rec = $(`#method-buttons .seg:nth-child(${METHODS.indexOf(IND[S.ind].rec.m) + 1})`);
  rec.classList.add("rec");
  rec.title = t("ui.recommended");

  // one control per parameter that a visible map needs (classes, σ interval, limits)
  const ms = usedMethods(), blocks = [];
  // the controls are rebuilt on every change: keep the keyboard focus on the − / + that was pressed
  const refocus = document.activeElement?.closest?.(".ctl-k") ? document.activeElement.dataset.step : null;
  if (ms.some((m) => K_METHODS.includes(m))) {
    // number of classes (3–9): just the number with a small − / +
    const step = (d) => { S.k = Math.min(9, Math.max(3, S.k + d)); S.touched = true; update(); };
    const kStep = el("div", { class: "k-step", role: "group", "aria-label": t("ui.classes") },
      el("button", { type: "button", "data-step": "-1", "aria-label": "−", disabled: S.k <= 3, onclick: () => step(-1) }, "−"),
      el("output", { text: String(S.k), "aria-label": classesN(S.k) }),
      el("button", { type: "button", "data-step": "1", "aria-label": "+", disabled: S.k >= 9, onclick: () => step(1) }, "+"));
    blocks.push(ctlBlock(t("ui.classes"), "ctl-k", kStep));
  }
  if (ms.includes("stddev")) {
    const box = el("div", { class: "segmented small" });
    segmented(box, [1, 0.5], S.sdStep, (v) => { S.sdStep = v; update(); }, (v) => (v === 1 ? "1 σ" : "½ σ"));
    blocks.push(ctlBlock(t("ui.interval"), "ctl-sd", box));
  }
  if (ms.includes("manual")) blocks.push(ctlBlock(t("ui.limits"), "ctl-lim", limitsControl(cur)));
  $("#class-controls").replaceChildren(...blocks);
  if (refocus) $(`.ctl-k [data-step="${refocus}"]`)?.focus();

  // colour scheme: two small colour strips (desktop; phones use the default scheme).
  // It applies to every map that is not standard deviation (that one is always diverging), so
  // the choice follows those maps: diverging needs a meaningful midpoint of the indicator.
  const free = CURS.filter((c) => c.method !== "stddev");
  const shown = free[0]?.scheme ?? "div";
  const off = { seq: !free.length || cur.cfg.lockDiverging, div: free.length > 0 && cur.cfg.midpoint == null };
  const availableSchemes = ["seq", "div"].filter((scheme) => !off[scheme]);
  const schemeControl = $(".ctl-scheme");
  schemeControl.classList.toggle("single-scheme", availableSchemes.length === 1);
  const five = [0, 1, 2, 3, 4].map((i) => ({ lo: i, hi: i + 1 }));
  const strips = { seq: sequential(5, S.palettes.seq || "blue"), div: diverging(five, 2.5, S.palettes.div || "plumOrange") };
  $("#scheme-swatches").replaceChildren(...["seq", "div"].map((v) => {
    const name = t(v === "seq" ? "ui.sequential" : "ui.diverging");
    const choice = el("div", { class: "scheme-choice" });
    choice.append(el("button", { type: "button", class: "sw-btn", title: name, "aria-label": name, "aria-pressed": v === shown ? "true" : "false",
      disabled: off[v], onclick: () => { if (v !== shown) { S.scheme = v; update(); } } }, strips[v].map((c) => el("i", { style: `background:${c}` }))));
    const toggle = el("button", { type: "button", class: "scheme-palette-toggle", id: `palette-toggle-${v}`, disabled: off[v], "aria-expanded": String(paletteMenuOpen && paletteMenuScheme === v), "aria-controls": `palette-menu-${v}`, "aria-label": `${t("ui.palette")}: ${name}` }, "⌄");
    const menu = el("div", { class: "palette-menu scheme-palette-menu", id: `palette-menu-${v}`, role: "listbox", hidden: !(paletteMenuOpen && paletteMenuScheme === v) });
    menu.replaceChildren(...paletteOptions(v, S.palettes[v] || (v === "seq" ? "blue" : "plumOrange")));
    toggle.onclick = () => togglePaletteMenu(v, `palette-toggle-${v}`, menu, toggle);
    choice.append(toggle, menu);
    return choice;
  }));
  const paletteScheme = availableSchemes.length === 1 ? availableSchemes[0] : shown;
  renderPalettePicker(paletteScheme, off[paletteScheme]);
  $("#scheme-note").textContent = S.method !== "stddev" && cur.scheme === "div" && cur.mid !== 0
    ? t("ui.midpointLabel", { m: `${num(cur.mid, dec(cur))} ${t(`indicators.${S.ind}.unitShort`)}` }) : "";

  const ct = $("#compare-toggle");
  ct.setAttribute("aria-pressed", S.cmp ? "true" : "false");
  $(".ico", ct).textContent = S.cmp ? "×" : "+";
  $(".txt", ct).textContent = t(S.cmp ? "ui.compareClose" : "ui.compare");
  ct.onclick = () => { S.cmp = S.cmp ? null : S.method === "equal" ? "quantile" : "equal"; update(); };
}

function limitsControl(cur) {
  const lim = cur.limits;
  const decimalComma = S.lang === "de" || S.lang === "ru";
  const value = decimalComma ? lim.map((x) => String(x).replace(".", ",")).join("; ") : lim.join(", ");
  const input = el("input", {
    type: "text", class: "limits", spellcheck: "false",
    value, style: `--limits-size: ${Math.max(9, value.length + 1)}ch`,
    "aria-label": t("ui.limits"), title: t("ui.limitsHint"),
  });
  const apply = () => {
    // In decimal-comma locales, a comma followed by a space is still accepted as a list separator.
    const separators = decimalComma ? /[;\s]+|,(?=\s|$)/ : /[,;\s]+/;
    const vals = input.value.split(separators).filter(Boolean).map((token) => {
      const signed = token.replace("−", "-");
      return Number(decimalComma ? signed.replace(",", ".") : signed);
    });
    if (!vals.length || !vals.every(Number.isFinite)) {
      input.setCustomValidity(t("ui.limitsHint"));
      input.reportValidity();
      return;
    }
    S.manual[S.ind] = vals;
    update();
  };
  input.addEventListener("input", () => input.setCustomValidity(""));
  input.addEventListener("change", apply);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") apply(); });
  const reset = el("button", { type: "button", class: "ghost", text: t("ui.reset"), onclick: () => { delete S.manual[S.ind]; update(); } });
  const { min, max } = cur.st;
  const ignored = lim.filter((x) => !(x > min && x < max));
  const warn = ignored.length
    ? el("span", { class: "limits-warn", text: t("ui.ignoredLimits", { min: num(min, dec(cur)), max: num(max, dec(cur)), list: ignored.map((x) => fmt(x, 6)).join(", ") }) })
    : null;
  return el("div", { class: "limits-control" }, el("div", { class: "limits-row" }, input, reset), warn);
}

// ---------- legends ----------
const classLabel = (c, cur) => `${num(c.lo, dec(cur))} – ${num(c.hi, dec(cur))}`;
const fmtSd = (x) => `${x > 0 ? "+" : ""}${fmt(x, 2)} σ`;
const sdLabel = (c) => (c.openLo ? "< " + fmtSd(c.sd + S.sdStep / 2) : c.openHi ? "> " + fmtSd(c.sd - S.sdStep / 2)
  : fmtSd(c.sd - S.sdStep / 2) + " … " + fmtSd(c.sd + S.sdStep / 2));

function legendRows(cur, panelIndex, compact) {
  const max = Math.max(...cur.counts);
  const rows = cur.classes.map((c, i) => el("li", { "data-c": i, onmouseenter: () => dimTo(panelIndex, i), onmouseleave: () => dimTo(panelIndex, null) },
    el("span", { class: "sw", style: `background:${cur.colors[i]}` }),
    el("span", { class: "lab" }, classLabel(c, cur), !compact && c.sd != null ? el("small", { text: ` ${sdLabel(c)}` }) : null),
    compact ? null : el("span", { class: "bar" }, el("i", { style: `width:${max ? (100 * cur.counts[i]) / max : 0}%` })),
    el("span", { class: "n", text: String(cur.counts[i]) })));
  rows.reverse(); // high values first
  return rows;
}
// a <select> is as wide as its longest option; size it to the chosen one instead
// (measured again once the web font has loaded, since the fallback font has other widths)
const fitted = new Map();
document.fonts?.ready.then(() => { for (const [sel, slack] of fitted) if (sel.isConnected) fitSelect(sel, slack); });
function fitSelect(sel, slack = 14) {
  for (const s of fitted.keys()) if (!s.isConnected) fitted.delete(s); // lists that were rebuilt
  fitted.set(sel, slack);
  const probe = fitSelect.probe || (fitSelect.probe = document.body.appendChild(el("span", { class: "select-probe", "aria-hidden": "true" })));
  const cs = getComputedStyle(sel);
  probe.style.font = cs.font;
  probe.style.letterSpacing = cs.letterSpacing;
  probe.textContent = sel.options[sel.selectedIndex]?.text || "";
  sel.style.width = `${Math.ceil(probe.getBoundingClientRect().width) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + slack}px`;
}
function noDataRow(cur) {
  const nd = [...panels[0].paths[level()].keys()].filter((id) =>
    (!S.country || GEO.names[id]?.[1] === S.country) && cur.meta.values[id] == null).length;
  return el("li", { class: "nodata" },
    el("span", { class: "sw hatch" }), el("span", { class: "lab", text: t("ui.noData") }), el("span", { class: "bar" }), el("span", { class: "n", text: String(nd) }));
}
function renderLegend(cur) {
  const ind = t(`indicators.${S.ind}`);
  // the legend card's title is the indicator picker
  const sel = $("#ind-select");
  sel.value = S.ind;
  fitSelect(sel);
  sel.title = ind.name; // the full name ("Unemployment rate") as a tooltip; the title stays short
  // the legend names only the unit; everything about the data (source, year, NUTS level, update,
  // projection, boundaries) is one caption line under the map. On a phone the unit sits right above
  // the legend under the map, and the caption comes last, after the outermost regions.
  const phone = document.body.classList.contains("phone");
  $("#legend-unit").textContent = phone ? "" : ind.unit;
  $(".pl-head", panels[0].root).replaceChildren(phone ? el("p", { class: "pl-unit", text: ind.unit }) : "");
  const updated = cur.meta.updated ? `, ${t("ui.updated", { d: new Intl.DateTimeFormat(S.lang === "en" ? "en-GB" : S.lang, { dateStyle: "medium" }).format(new Date(cur.meta.updated)) })}` : "";
  const caption = () => [`${t("ui.data")}: `, el("a", { href: EUROSTAT(cur.meta.dataset), target: "_blank", rel: "noopener", title: cur.meta.dataset, text: "Eurostat" }),
    `, ${`${ind.period}${updated}`.replace(/\.$/, "")}. ${t("ui.projNote")}`]; // no double dot after "г."
  for (const n of $$(".map-note")) n.replaceChildren(...caption());
  $(".phone-src", panels[0].root).replaceChildren(...(phone ? caption() : []));
  const rows = legendRows(cur, 0, false);
  rows.push(noDataRow(cur));
  $("#legend").replaceChildren(...rows);
}
// The indicator picker, the data statistics and histogram A live in
// the side cards for one map; in comparison they move into the map card, because the side
// cards (which describe map A only) are hidden then.
// On a phone the indicator is the title above the map, followed by the settings (method, classes);
// the legend follows right under the map with the unit, and the side legend card is hidden.
function placeShared(two) {
  const phone = !two && PHONE.matches, key = `${two}|${phone}`;
  if (placeShared.key === key) return;
  placeShared.key = key;
  document.body.classList.toggle("head-top", two);
  document.body.classList.toggle("phone", phone);
  const ind = $("#ind-block"), hist = $("#hist"), stats = $("#stats"), dist = $("#dist-card");
  // phone: what is shown (indicator) first, then how (method, classes), then the map
  const controls = $(".controls");
  if (phone) $(".ch-ind").after(controls);
  else $("header.top").after(controls);
  if (two || phone) $(".ch-ind").append(ind);
  else $("#legend-card").prepend(ind);
  (two ? $(".ch-stats") : dist).append(stats, $("#gvf-note"));
  if (two) $(".panel-dist", panels[0].root).append(hist);
  else dist.insertBefore(hist, stats.parentNode === dist ? stats : null);
}
const methodBlock = (id) => {
  const m = t(`methods.${id}`);
  return [...paras(m.how), el("h3", { text: t("ui.useWhen") }), list(m.when),
    el("h3", { text: t("ui.watchOut") }), el("div", { class: "caution" }, list(m.caution)),
    methodSources(m)];
};
function renderPanels() {
  const two = CURS.length > 1;
  if (renderPanels.phone !== PHONE.matches) {
    renderPanels.phone = PHONE.matches;
    $$(".insets-wrap").forEach((d) => { d.open = !PHONE.matches; });
  }
  document.body.classList.toggle("comparing", two);
  placeShared(two);
  requestAnimationFrame(updateScale);
  panels.forEach((P, i) => {
    const cur = CURS[i];
    P.root.hidden = !cur;
    if (!cur) return;
    paint(P, cur);
    if (!two) {
      P.head.replaceChildren();
      if (i === 0 && PHONE.matches) P.legend.replaceChildren(...legendRows(cur, i, true), noDataRow(cur));
      else P.legend.replaceChildren();
      return;
    }
    const meta = el("span", { class: "panel-meta", text: `GVF ${num(cur.gvf, 2)} · ${classesN(cur.classes.length)}` });
    // in comparison each map picks its own method from a list; the shared method row is hidden
    const recM = IND[S.ind].rec.m;
    const pick = el("select", { "aria-label": `${t("ui.method")} ${"AB"[i]}` }, METHODS.map((id) => el("option", {
      value: id, selected: id === cur.method, text: t(`methods.${id}.short`) + (id === recM ? "  •" : ""), title: id === recM ? t("ui.recommended") : null,
    })));
    pick.onchange = () => { if (i === 0) { S.method = pick.value; S.touched = true; } else S.cmp = pick.value; update(); };
    P.head.replaceChildren(el("span", { class: "badge", text: "AB"[i] }), el("label", { class: "method-pick" }, pick), meta);
    fitSelect(pick);
    $(".panel-method", P.root).replaceChildren(...methodBlock(cur.method));
    P.legend.replaceChildren(...legendRows(cur, i, true), noDataRow(cur));
  });
}
function dimTo(panelIndex, i) {
  const P = panels[panelIndex];
  P.root.classList.toggle("dimming", i != null);
  $$(".regions path", P.root).forEach((p) => p.classList.toggle("on", i != null && p.dataset.c === String(i)));
  highlightLegends(panelIndex === 0 ? [i] : [null, i]);
}
// classes[i] = highlighted class in map i (undefined/null = none)
function highlightLegends(classes) {
  const mark = (lis, c) => lis.forEach((li) => li.classList.toggle("hl", c != null && li.dataset.c === String(c)));
  mark($$("#legend li"), classes[0]);
  panels.forEach((P, i) => mark($$("li", P.legend), classes[i]));
}

// ---------- histogram ----------
let HG = null; // geometry of map A's histogram, used for dragging limits
// One histogram per visible map, each coloured with the classes of its own method.
// Map A's histogram (#hist) is the draggable one; in comparison it moves under map A.
function renderHistogram() {
  const two = CURS.length > 1;
  const v = CURS[0].sorted;
  const canLog = v[0] > 0;
  const log = canLog && (S.log ?? CURS[0].cfg.log);
  // one switch in the side card, and one per map in comparison; all show the same state
  for (const box of [$("#log-toggle"), ...$$(".log-cb")]) {
    box.checked = log; box.disabled = !canLog;
    box.onchange = () => { S.log = box.checked; update(); };
  }
  // under the maps the histograms are about twice as wide as in the side card: a wider
  // drawing keeps the labels at their normal size
  const W = two ? 600 : 360;
  HG = drawHistogram($("#hist"), CURS[0], log, W);
  if (two) drawHistogram($(".panel-dist .hist-static", panels[1].root), CURS[1], log, W);
}
function drawHistogram(svg, cur, log, W = 360) {
  const H = 150, m = { l: 6, r: 6, t: 10, b: 34 };
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const v = cur.sorted;
  const f = log ? Math.log10 : (x) => x;
  const lo = f(v[0]), hi = f(v[v.length - 1]);
  const span = W - m.l - m.r;
  const x = (val) => m.l + ((f(val) - lo) / (hi - lo || 1)) * span;
  const inv = (px) => { const u = lo + ((px - m.l) / span) * (hi - lo); return log ? 10 ** u : u; };
  const nb = 44, bw = (hi - lo) / nb;
  const bins = new Array(nb).fill(0);
  for (const val of v) bins[Math.min(nb - 1, Math.floor((f(val) - lo) / (bw || 1)))]++;
  const bmax = Math.max(...bins);
  const base = H - m.b;
  const y = (n) => base - (n / bmax) * (base - m.t);
  const kids = [];
  const px = span / nb;
  // class extents in x; the outer classes extend to the plot edges
  const cx = cur.classes.map((c, j) => [j === 0 ? -Infinity : x(c.lo), j === cur.classes.length - 1 ? Infinity : x(c.hi)]);
  bins.forEach((n, i) => {
    if (!n) return;
    const h = Math.max(1, base - y(n));
    const bx0 = m.l + i * px + 0.5, bx1 = bx0 + Math.max(1, px - 1);
    const g = el("g", { class: "hbar" });
    // split the bar where a class limit crosses it, so every part has its class colour
    cx.forEach(([a, b], j) => {
      const s0 = Math.max(bx0, a), s1 = Math.min(bx1, b);
      if (s1 > s0) g.append(el("rect", { x: s0, y: base - h, width: s1 - s0, height: h, fill: cur.colors[j] }));
    });
    const a = log ? 10 ** (lo + i * bw) : lo + i * bw, b = log ? 10 ** (lo + (i + 1) * bw) : lo + (i + 1) * bw;
    g.append(el("title", { text: `${num(a, dec(cur))} – ${num(b, dec(cur))}: ${n} ${t("ui.regions")}` }));
    kids.push(g);
  });
  // class strip
  const sy = base + 4;
  cur.classes.forEach((cl, i) => {
    kids.push(el("rect", { x: x(cl.lo), y: sy, width: Math.max(0.8, x(cl.hi) - x(cl.lo)), height: 8, fill: cur.colors[i], class: "strip" }));
  });
  // limits: dashed line + grip (the grips of map A can be dragged)
  const limits = cur.classes.slice(0, -1).map((c) => c.hi);
  limits.forEach((l) => {
    const lx = x(l);
    kids.push(el("line", { x1: lx, x2: lx, y1: m.t - 4, y2: base + 12, class: "brk" }));
    kids.push(el("circle", { cx: lx, cy: m.t - 5, r: 3.2, class: "grip" }));
  });
  if (cur.scheme === "div" && cur.mid >= v[0] && cur.mid <= v[v.length - 1]) {
    kids.push(el("line", { x1: x(cur.mid), x2: x(cur.mid), y1: m.t, y2: base + 12, class: "mid" }));
  }
  // axis ticks
  const ty = base + 13;
  const ticks = log ? logTicks(v[0], v[v.length - 1]) : niceTicks(v[0], v[v.length - 1], 5);
  for (const tk of ticks) {
    const tx = x(tk);
    if (tx < m.l - 0.5 || tx > W - m.r + 0.5) continue;
    kids.push(el("line", { x1: tx, x2: tx, y1: ty, y2: ty + 4, class: "tick" }));
    kids.push(el("text", { x: tx, y: ty + 15, class: "tl", "text-anchor": "middle", text: fmt(tk, 2) }));
  }
  kids.push(el("line", { x1: m.l, x2: W - m.r, y1: base + 0.5, y2: base + 0.5, class: "base" }));
  svg.replaceChildren(el("title", { text: t("ui.histEditHint") }), ...kids);
  return { W, x, inv, limits, min: v[0], max: v[v.length - 1] };
}
function niceTicks(a, b, n) {
  const span = b - a, step0 = span / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).find((s) => span / s <= n) || 10 * mag;
  const out = [];
  for (let v = Math.ceil(a / step) * step; v <= b + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}
function logTicks(a, b) {
  const out = [];
  for (let e = Math.floor(Math.log10(a)); e <= Math.ceil(Math.log10(b)); e++) {
    for (const mlt of [1, 2, 5]) { const v = mlt * 10 ** e; if (v >= a && v <= b) out.push(v); }
  }
  return out.length > 7 ? out.filter((v) => Math.log10(v) % 1 === 0) : out;
}

// Drag a limit to move it; double-click to add or remove one. Any method
// becomes "manual", starting from the limits it currently shows.
function setupHistogramEditing() {
  const svg = $("#hist");
  let drag = null, frame = 0;
  const svgX = (e) => { const r = svg.getBoundingClientRect(); return (e.clientX - r.left) * (HG.W / r.width); };
  const tolerance = (e) => { const r = svg.getBoundingClientRect(); return (e.pointerType === "mouse" ? 6 : 14) * (HG.W / r.width); };
  const nearest = (e) => {
    const sx = svgX(e); let best = -1, bd = tolerance(e);
    HG.limits.forEach((l, i) => { const d = Math.abs(HG.x(l) - sx); if (d < bd) { bd = d; best = i; } });
    return best;
  };
  // round to the precision one screen pixel represents, so values stay readable
  const valueAt = (sx) => {
    const e = Math.ceil(Math.log10(Math.abs(HG.inv(sx + 1) - HG.inv(sx)) || 1e-9));
    const step = 10 ** e;
    return +(Math.round(HG.inv(sx) / step) * step).toFixed(Math.max(0, -e));
  };
  const toManual = () => {
    if (S.method !== "manual") S.method = "manual";
    S.touched = true;
    S.manual[S.ind] = [...HG.limits]; // drop ignored (out-of-range) limits, keep the visible ones
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); }); };

  svg.addEventListener("pointerdown", (e) => {
    const i = nearest(e);
    if (i < 0) return;
    e.preventDefault();
    svg.setPointerCapture(e.pointerId);
    toManual();
    drag = { i };
    svg.classList.add("dragging");
    schedule();
  });
  svg.addEventListener("pointermove", (e) => {
    if (!drag) { svg.style.cursor = nearest(e) >= 0 ? "ew-resize" : ""; return; }
    const lims = S.manual[S.ind], i = drag.i;
    const lower = i > 0 ? lims[i - 1] : HG.min, upper = i < lims.length - 1 ? lims[i + 1] : HG.max;
    const val = valueAt(svgX(e));
    if (val > lower && val < upper) { lims[i] = val; schedule(); }
  });
  const end = () => { drag = null; svg.classList.remove("dragging"); };
  svg.addEventListener("pointerup", end);
  svg.addEventListener("pointercancel", end);
  svg.addEventListener("dblclick", (e) => {
    const i = nearest(e);
    toManual();
    const lims = S.manual[S.ind];
    if (i >= 0) { if (lims.length > 1) lims.splice(i, 1); }
    else {
      const val = valueAt(svgX(e));
      if (val > HG.min && val < HG.max && !lims.includes(val)) { lims.push(val); lims.sort((a, b) => a - b); }
    }
    update();
  });
}

// ---------- stats & texts ----------
function renderStats(cur) {
  const s = cur.st;
  const item = (k, v, title) => el("div", { title }, el("dt", { text: t(k) }), el("dd", { text: v }));
  $("#stats").replaceChildren(
    item("ui.statN", String(s.n)),
    // GVF (0–1) and skewness are ratios, so they keep two decimals
    item("ui.statMean", num(s.mean, dec(cur))),
    item("ui.statMedian", num(s.median, dec(cur))),
    item("ui.statSd", num(s.sd, dec(cur))),
    item("ui.statSkew", num(s.skew, 2)),
    // (in comparison this item is hidden: each map shows its own GVF in its head)
    item("ui.statGvf", num(cur.gvf, 2)));
}
const paras = (arr) => (Array.isArray(arr) ? arr : [arr]).map((p) => el("p", { text: p }));
const list = (arr) => el("ul", {}, (Array.isArray(arr) ? arr : [arr]).map((p) => el("li", { text: p })));
const refText = (key) => t(`refs.${key}`);
function methodSources(m) {
  const refs = m.refs || [];
  if (!refs.length) return null;
  return el("details", { class: "refs-mini" },
    el("summary", { text: t("ui.sources") }),
    el("ul", {}, refs.map((key) => el("li", { text: refText(key) }))));
}
function guideSources(keys) {
  return el("details", { class: "refs-mini" },
    el("summary", { text: t("ui.sources") }),
    el("ul", {}, keys.map((key) => el("li", { text: refText(key) }))));
}
function addCitation(paragraph, label) {
  if (!paragraph) return;
  const text = paragraph.textContent.replace(/[.!?…]\s*$/, "");
  paragraph.textContent = text;
  paragraph.append(" (", label, ").");
}

function renderTexts() {
  const m = t(`methods.${S.method}`);
  $("#method-name").textContent = m.name;
  $("#m-how").replaceChildren(...paras(m.how));
  $("#m-when").replaceChildren(list(m.when));
  $("#m-caution").replaceChildren(list(m.caution));
  const refs = m.refs || [];
  $("#method-sources").hidden = refs.length === 0;
  $("#method-sources").replaceChildren(...(methodSources(m)?.childNodes || []));
}

function renderStatic() {
  document.title = t("ui.pageTitle");
  $$("[data-i18n]").forEach((n) => { n.textContent = t(n.dataset.i18n); });
  $$("[data-i18n-aria]").forEach((n) => { n.setAttribute("aria-label", t(n.dataset.i18nAria)); n.title = t(n.dataset.i18nAria); });
  $$("[data-i18n-title]").forEach((n) => { n.title = t(n.dataset.i18nTitle); });
  $$("[data-i18n-label]").forEach((n) => { n.setAttribute("aria-label", t(n.dataset.i18nLabel)); }); // screen readers only, no tooltip
  // language switch
  const langSel = $("#lang");
  langSel.replaceChildren(...LANGS.map((l) => el("option", { value: l, selected: l === S.lang, text: l.toUpperCase(), title: LANG_NAMES[l] })));
  langSel.onchange = async () => { S.lang = langSel.value; S.langSet = true; await loadLang(S.lang); renderStatic(); update(); };
  fitSelect(langSel, 4);
  $("#lang-note").hidden = T.meta.ready !== false;
  // comparison table
  const rows = METHODS.map((id) => el("tr", {}, el("th", { scope: "row", text: t(`methods.${id}.short`) }), ...t(`compare.${id}`).map((c) => el("td", { text: c }))));
  $("#compare tbody").replaceChildren(...rows);
  // illustrations, drawn with the same palettes as the map
  const strip = (colors, mid) => el("div", { class: "ramp" + (mid ? " has-mid" : "") }, colors.map((c) => el("span", { style: `background:${c}` })));
  const row = (label, s) => el("div", { class: "ramp-row" }, el("span", { class: "ramp-lab", text: label }), s);
  const fake = (n) => Array.from({ length: n }, (_, i) => ({ lo: i - n / 2, hi: i + 1 - n / 2 })); // n classes around 0
  const classNotes = paras(t("guide.classes"));
  addCitation(classNotes[0], "Slocum et al. (2022)");
  $("#guide-classes").replaceChildren(
    el("div", { class: "ramps", id: "k-demo" }),  // filled by renderClassDemo
    ...classNotes,
    guideSources(["slocum"]));
  renderClassDemo();
  const schemeNotes = paras(t("guide.scheme"));
  addCitation(schemeNotes[1], "Brewer (1994)");
  $("#guide-scheme").replaceChildren(
    el("div", { class: "ramps" }, row(t("ui.sequential"), strip(sequential(6))), row(t("ui.diverging"), strip(diverging(fake(6), 0), true))),
    ...schemeNotes,
    guideSources(["brewer1994"]));
}

// "How many classes?": one ramp with − / +. A demonstration on its own: it does not change the map
let demoK = 5;
function renderClassDemo() {
  const box = $("#k-demo");
  if (!box) return;
  const minus = el("button", { type: "button", "aria-label": "−", onclick: () => step(-1) }, "−");
  const plus = el("button", { type: "button", "aria-label": "+", onclick: () => step(1) }, "+");
  const out = el("output"), ramp = el("div", { class: "ramp" });
  const show = () => {
    out.textContent = String(demoK);
    out.setAttribute("aria-label", classesN(demoK));
    minus.disabled = demoK <= 3; plus.disabled = demoK >= 9;
    ramp.replaceChildren(...sequential(demoK).map((c) => el("span", { style: `background:${c}` })));
  };
  // only the ramp changes, so the pressed button keeps its focus
  const step = (d) => { demoK = Math.min(9, Math.max(3, demoK + d)); show(); };
  box.replaceChildren(el("div", { class: "ramp-row" },
    el("div", { class: "k-step k-demo-step", role: "group", "aria-label": t("ui.classes") }, minus, out, plus), ramp));
  show();
}

// ---------- update ----------
function update() {
  CURS = usedMethods().map(compute);
  const cur = CURS[0];
  renderPanels();
  renderControls(cur);
  renderLegend(cur);
  // stepped strips that open and close the guide: the classes of the map above
  for (const s of $$(".class-strip")) s.replaceChildren(...cur.colors.map((c) => el("i", { style: `background:${c}` })));
  renderHistogram();
  renderStats(cur);
  renderTexts();
  writeHash();
  if (pinned) { pinned = null; hideTip(); }
}

function setupSidebarScroll(workspace, controls) {
  const side = $(".side", workspace);
  window.addEventListener("wheel", (event) => {
    const { deltaMode, deltaX, deltaY } = event;
    if (!event.cancelable || event.defaultPrevented || event.ctrlKey || event.metaKey ||
        event.shiftKey || Math.abs(deltaY) <= Math.abs(deltaX)) return;
    if (event.target.closest(".side, .country-options, select")) return;
    if (workspace.getBoundingClientRect().top < controls.offsetHeight - 1 ||
        getComputedStyle(side).overflowY !== "auto") return;

    const remaining = deltaY > 0
      ? side.scrollHeight - side.clientHeight - side.scrollTop
      : side.scrollTop;
    if (remaining <= 1) return;

    event.preventDefault();
    const unit = deltaMode === 1 ? parseFloat(getComputedStyle(side).lineHeight)
      : deltaMode === 2 ? side.clientHeight : 1;
    side.scrollTop += deltaY * unit;
  }, { passive: false });
}

async function init() {
  readHash();
  const [geo, data] = await Promise.all([fetch(`data/geo.json?v=${VERSION}`).then((r) => r.json()), fetch(`data/indicators.json?v=${VERSION}`).then((r) => r.json()), loadLang(S.lang)]);
  GEO = geo; DATA = data;
  buildMaps();
  setupHistogramEditing();
  renderStatic();
  update();
  if (S.country) focusCountry(S.country);
  PHONE.addEventListener("change", () => { closePaletteMenus(); update(); });
  const workspace = $("main.grid");
  const controls = $(".controls");
  setupSidebarScroll(workspace, controls);
  const methodRefs = $("#method-sources");
  const side = methodRefs.closest(".side");
  methodRefs.addEventListener("toggle", () => {
    if (!methodRefs.open || getComputedStyle(side).overflowY !== "auto") return;
    const column = side.getBoundingClientRect();
    const sources = methodRefs.getBoundingClientRect();
    const reveal = Math.min(sources.bottom - column.bottom + 8, sources.top - column.top);
    if (reveal > 0) side.scrollTop += Math.ceil(reveal);
  });
  const updateWorkspace = () => {
    const top = workspace.offsetTop + parseFloat(getComputedStyle(workspace).paddingTop);
    workspace.style.setProperty("--workspace-top", `${top}px`);
  };
  const headerSize = new ResizeObserver(updateWorkspace);
  headerSize.observe($(".top"));
  headerSize.observe(controls);
  updateWorkspace();

  const mapSize = new ResizeObserver(updateScale);
  for (const P of panels) {
    mapSize.observe(P.svg);
    mapSize.observe($(".map-area", P.root));
  }
  document.body.classList.add("ready");
}
init();
