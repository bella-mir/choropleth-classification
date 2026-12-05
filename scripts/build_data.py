"""Download (optional) and convert Eurostat indicators to site/data/indicators.json.

Each region gets the value of the target year; where that year is missing,
the most recent earlier year (up to MAX_BACK years) is used and recorded.

Run:  python3 scripts/build_data.py            (uses raw/*.json)
      python3 scripts/build_data.py --download (refreshes raw/ from the Eurostat API)
"""
import json
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "raw"
OUT = ROOT / "site" / "data"
API = "https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/"
MAX_BACK = 3

# id, dataset, query filters, fixed dims for decoding, NUTS level, target year, decimals
INDICATORS = [
    dict(id="density", dataset="demo_r_d3dens", query="", fixed={}, level=3, year="2024", nd=1),
    dict(id="growth", dataset="demo_r_gind3", query="&indic_de=GROWRT", fixed={}, level=3, year="2024", nd=1),
    dict(id="migration", dataset="demo_r_gind3", query="&indic_de=CNMIGRATRT", fixed={}, level=3, year="2024", nd=1),
    dict(id="age65", dataset="demo_r_pjanind3", query="&indic_de=PC_Y65_MAX&unit=PC", fixed={}, level=3, year="2025", nd=1),
    dict(id="unemployment", dataset="lfst_r_lfu3rt", query="&sex=T&age=Y15-74&isced11=TOTAL&unit=PC", fixed={}, level=2, year="2025", nd=1),
    dict(id="gdp", dataset="nama_10r_3gdp", query="&unit=PPS_HAB_EU27_2020", fixed={}, level=3, year="2023", nd=0),
]


# Gap-filling for density: Eurostat defines it as annual average population
# (mean of 1 Jan of year and year+1) / land area. Regions whose NUTS 2024 codes
# are new (BE, HR, IT, EE, NO, RS) lack the ready-made value but have both inputs.
DENSITY_INPUTS = {
    "pop": "demo_r_pjanaggr3?sex=T&age=TOTAL&unit=NR",
    "area_land": "reg_area3?landuse=L0008&unit=KM2",
}


def raw_path(ind):
    return RAW / f"{ind['id']}.json"


def download(ind):
    since = int(ind["year"]) - MAX_BACK
    url = f"{API}{ind['dataset']}?format=JSON&lang=EN&sinceTimePeriod={since}{ind['query']}"
    print("GET", url)
    with urllib.request.urlopen(url, timeout=120) as r:
        raw_path(ind).write_bytes(r.read())


def decode(path, fixed):
    """JSON-stat 2.0 -> {time: {geo: value}}; dimensions other than geo/time
    take the category named in `fixed`, else their first category."""
    d = json.load(open(path, encoding="utf-8"))
    ids, size, dims = d["id"], d["size"], d["dimension"]
    idx = {k: dims[k]["category"]["index"] for k in ids}
    strides = [1] * len(ids)
    for i in range(len(ids) - 2, -1, -1):
        strides[i] = strides[i + 1] * size[i + 1]
    base = 0
    for i, k in enumerate(ids):
        if k not in ("geo", "time"):
            base += idx[k][fixed.get(k, next(iter(idx[k])))] * strides[i]
    gi, ti = ids.index("geo"), ids.index("time")
    out = {}
    for t, tpos in idx["time"].items():
        m = {}
        for g, gpos in idx["geo"].items():
            v = d["value"].get(str(base + gpos * strides[gi] + tpos * strides[ti]))
            if v is not None:
                m[g] = v
        out[t] = m
    return out, d.get("updated")


def main():
    geo = json.load(open(OUT / "geo.json", encoding="utf-8"))
    wanted = {3: set(geo["main"]["n3"]), 2: set(geo["main"]["n2"])}
    for ins in geo["insets"]:
        wanted[3] |= set(ins["n3"])
        wanted[2] |= set(ins["n2"])

    result = {}
    for ind in INDICATORS:
        if "--download" in sys.argv or not raw_path(ind).exists():
            download(ind)
        series, updated = decode(raw_path(ind), ind["fixed"])
        target = int(ind["year"])
        values, years = {}, {}
        for nid in sorted(wanted[ind["level"]]):
            for y in range(target, target - MAX_BACK - 1, -1):
                v = series.get(str(y), {}).get(nid)
                if v is not None:
                    values[nid] = round(v, ind["nd"])
                    if y != target:
                        years[nid] = y
                    break
        computed = []
        if ind["id"] == "density":
            for name, q in DENSITY_INPUTS.items():
                f = RAW / f"{name}.json"
                if "--download" in sys.argv or not f.exists():
                    ds, qs = q.split("?")
                    url = f"{API}{ds}?format=JSON&lang=EN&sinceTimePeriod={target - 1}&{qs}"
                    print("GET", url)
                    with urllib.request.urlopen(url, timeout=120) as r:
                        f.write_bytes(r.read())
            pop, _ = decode(RAW / "pop.json", {})
            area, _ = decode(RAW / "area_land.json", {})
            y0, y1 = str(target), str(target + 1)
            for nid in sorted(wanted[3] - set(values)):
                try:
                    v = (pop[y0][nid] + pop[y1][nid]) / 2 / area[y0][nid]
                except (KeyError, ZeroDivisionError):
                    continue
                values[nid] = round(v, ind["nd"])
                computed.append(nid)
        result[ind["id"]] = {
            "dataset": ind["dataset"],
            "level": ind["level"],
            "year": ind["year"],
            "updated": updated,
            "decimals": ind["nd"],
            "values": values,
            "fallbackYears": years,
            "computed": computed,
        }
        print(f"{ind['id']:13s} {len(values):5d} regions, {len(years):3d} from earlier years, {len(computed)} computed")

    dest = OUT / "indicators.json"
    dest.write_text(json.dumps(result, separators=(",", ":")), encoding="utf-8")
    print(dest, round(dest.stat().st_size / 1024), "KB")


if __name__ == "__main__":
    main()
