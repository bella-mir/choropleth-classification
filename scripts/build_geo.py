"""Build site/data/geo.json: SVG path strings for NUTS 2024 (levels 2 and 3),
background countries, country borders and the eight standard Eurostat insets.

Main map: EPSG:3035 (ETRS89-LAEA), coordinates in km.
Insets: local Lambert azimuthal equal-area projection per territory, scaled
to fit a 100 x 100 box.

Run:  .venv/bin/python scripts/build_geo.py
"""
import json
from pathlib import Path

from pyproj import Transformer
from shapely.geometry import shape, box, mapping
from shapely.ops import transform, unary_union

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "raw_geo"
OUT = ROOT / "site" / "data"
OUT.mkdir(parents=True, exist_ok=True)

# Main frame in EPSG:3035 metres
FRAME = (2580_000, 1380_000, 7400_000, 5500_000)

# Eurostat's usual set of insets: NUTS code prefix -> label
INSETS = [
    ("ES70", "Canarias"),
    ("PT20", "Açores"),
    ("PT30", "Madeira"),
    ("FRY1", "Guadeloupe", (-61.9, 15.8, -60.9, 16.6)),  # frame without St-Martin / St-Barth
    ("FRY2", "Martinique"),
    ("FRY3", "Guyane"),
    ("FRY4", "La Réunion"),
    ("FRY5", "Mayotte"),
]
INSET_CODES = tuple(i[0] for i in INSETS)
EXCLUDE = ("NO0B",)  # Svalbard and Jan Mayen: no data, far outside the frame


def load(name):
    return json.load(open(RAW / name, encoding="utf-8"))["features"]


def path_d(geom, fx, fy, nd=0):
    """SVG path with absolute first point and relative moves; flips y."""
    parts = []

    def ring(coords, closed=True):
        pts = [(round(fx(x), nd), round(fy(y), nd)) for x, y in coords]
        # drop consecutive duplicates after rounding
        clean = [pts[0]]
        for p in pts[1:]:
            if p != clean[-1]:
                clean.append(p)
        if len(clean) < (4 if closed else 2):
            return
        fmt = (lambda v: f"{v:g}") if nd == 0 else (lambda v: f"{v:.{nd}f}".rstrip("0").rstrip("."))
        s = f"M{fmt(clean[0][0])} {fmt(clean[0][1])}"
        rel = []
        for (x0, y0), (x1, y1) in zip(clean, clean[1:]):
            rel.append(f"{fmt(x1 - x0)} {fmt(y1 - y0)}")
        s += "l" + " ".join(rel)
        parts.append(s + ("z" if closed else ""))

    def walk(g):
        t = g.geom_type
        if t == "Polygon":
            ring(g.exterior.coords)
            for r in g.interiors:
                ring(r.coords)
        elif t in ("MultiPolygon", "GeometryCollection", "MultiLineString"):
            for gg in g.geoms:
                walk(gg)
        elif t == "LineString":
            ring(g.coords, closed=False)

    walk(geom)
    return "".join(parts)


def main():
    out = {"frame": None, "main": {}, "insets": [], "names": {}}

    n3 = load("nuts_2024_l3.geojson")
    n2 = load("nuts_2024_l2.geojson")
    bn = load("bn_2024.geojson")
    cntr = load("cntr.geojson")

    x0, y0, x1, y1 = FRAME
    fb = box(*FRAME)
    k = 1 / 1000  # m -> km
    fx = lambda x: (x - x0) * k
    fy = lambda y: (y1 - y) * k
    out["frame"] = [0, 0, round((x1 - x0) * k), round((y1 - y0) * k)]

    for f in n3 + n2:
        p = f["properties"]
        out["names"][p["NUTS_ID"]] = [p["NAME_LATN"], p["CNTR_CODE"]]

    def nuts_paths(feats):
        d = {}
        for f in feats:
            nid = f["properties"]["NUTS_ID"]
            if nid.startswith(INSET_CODES) or nid.startswith(EXCLUDE):
                continue
            g = shape(f["geometry"]).intersection(fb)
            if g.is_empty:
                continue
            d[nid] = path_d(g, fx, fy)
        return d

    out["main"]["n3"] = nuts_paths(n3)
    out["main"]["n2"] = nuts_paths(n2)

    nuts_cntr = {f["properties"]["CNTR_CODE"] for f in n3 + n2}
    # GISCO uses EL/UK in NUTS but GR/UK in CNTR_ID
    bg = []
    for f in cntr:
        cid = f["properties"]["CNTR_ID"]
        if cid in nuts_cntr or cid == "EL":
            continue
        g = shape(f["geometry"]).intersection(fb)
        if not g.is_empty:
            bg.append(path_d(g, fx, fy))
    out["main"]["bg"] = "".join(bg)

    # Keep each NUTS country's full outline for focus mode; the shared layer
    # draws only land borders so every country stays legible at the Europe scale.
    lines = []
    country_borders = {}
    for f in bn:
        p = f["properties"]
        sides = {(p.get(k) or "")[:2] for k in ("LEFT_NUTS3", "RGHT_NUTS3")}
        # skip lines that belong only to countries without NUTS regions on the
        # map (Ukraine/Moldova/Belarus/Russia borders of candidate countries)
        if p["LEVL_CODE"] == 0 and sides & nuts_cntr:
            g = shape(f["geometry"]).intersection(fb)
            if not g.is_empty:
                d = path_d(g, fx, fy)
                for code in sides & nuts_cntr:
                    country_borders.setdefault(code, []).append(d)
                if p["COAS_FLAG"] == "F":
                    lines.append(d)
    out["main"]["borders"] = "".join(lines)
    out["main"]["countryBorders"] = {code: "".join(paths) for code, paths in country_borders.items()}

    # ---- insets from WGS84 data, each in its own LAEA
    n3w = load("nuts_2024_l3_4326_03m.geojson")  # 1:3M: small islands need detail
    n2w = load("nuts_2024_l2_4326_03m.geojson")
    cw = load("cntr_4326_10m.geojson")
    for code, label, *frame in INSETS:
        f3 = [f for f in n3w if f["properties"]["NUTS_ID"].startswith(code)]
        f2 = [f for f in n2w if f["properties"]["NUTS_ID"].startswith(code)]
        geoms = [shape(f["geometry"]) for f in f3]
        u = unary_union(geoms)
        lon, lat = u.centroid.x, u.centroid.y
        tr = Transformer.from_crs(
            "EPSG:4326", f"+proj=laea +lat_0={lat} +lon_0={lon} +datum=WGS84 +units=m", always_xy=True
        )
        proj = lambda g: transform(tr.transform, g)
        pu = proj(u)
        # frame the inset on the main islands: ignore parts < 0.5 % of the total
        # area (e.g. the Ilhas Selvagens, 280 km south of Madeira)
        parts = list(getattr(pu, "geoms", [pu]))
        big = [g for g in parts if g.area >= 0.005 * pu.area]
        if frame:
            fbox = proj(box(*frame[0]))
            big = [g for g in big if g.intersects(fbox)]
        bx0, by0, bx1, by1 = unary_union(big).bounds
        w, h = bx1 - bx0, by1 - by0
        side = max(w, h) * 1.12
        cx, cy = (bx0 + bx1) / 2, (by0 + by1) / 2
        ib = box(cx - side / 2, cy - side / 2, cx + side / 2, cy + side / 2)
        s = 100 / side
        ifx = lambda x: (x - (cx - side / 2)) * s
        ify = lambda y: ((cy + side / 2) - y) * s
        inset = {"code": code, "label": label, "km": round(side / 1000), "n3": {}, "n2": {}, "bg": ""}
        for f in f3:
            inset["n3"][f["properties"]["NUTS_ID"]] = path_d(proj(shape(f["geometry"])), ifx, ify, 1)
        for f in f2:
            inset["n2"][f["properties"]["NUTS_ID"]] = path_d(proj(shape(f["geometry"])), ifx, ify, 1)
        # neighbouring land (e.g. Suriname/Brazil next to Guyane)
        llbox = box(lon - 25, lat - 25, lon + 25, lat + 25)
        bgp = []
        for c in cw:
            if c["properties"]["CNTR_ID"] == "FR" or c["properties"]["CNTR_ID"] in ("ES", "PT"):
                continue
            g = shape(c["geometry"])
            if not g.intersects(llbox):
                continue
            pg = proj(g.intersection(llbox)).intersection(ib)
            if not pg.is_empty:
                bgp.append(path_d(pg, ifx, ify, 1))
        inset["bg"] = "".join(bgp)
        out["insets"].append(inset)

    dest = OUT / "geo.json"
    dest.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(dest, round(dest.stat().st_size / 1024), "KB",
          len(out["main"]["n3"]), "NUTS3,", len(out["main"]["n2"]), "NUTS2 in main frame")


if __name__ == "__main__":
    main()
