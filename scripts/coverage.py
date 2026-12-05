"""Check how well the raw Eurostat downloads cover the NUTS 2024 regions on the map.

For every indicator in build_data.INDICATORS and every year in its raw file,
prints how many map regions have a value, which countries are missing in the
target year, and a short distribution summary (useful when choosing methods
and manual limits).

Run after build_data.py --download:   python3 scripts/coverage.py
"""
import collections
import json
import statistics as st
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_data import INDICATORS, OUT, decode, raw_path  # noqa: E402


def map_regions():
    geo = json.load(open(OUT / "geo.json", encoding="utf-8"))
    ids = {3: set(geo["main"]["n3"]), 2: set(geo["main"]["n2"])}
    for ins in geo["insets"]:
        ids[3] |= set(ins["n3"])
        ids[2] |= set(ins["n2"])
    return ids


def main():
    regions = map_regions()
    for ind in INDICATORS:
        path = raw_path(ind)
        if not path.exists():
            print(f"{ind['id']}: {path.name} not found (run build_data.py --download)")
            continue
        series, _ = decode(path, ind["fixed"])
        want = regions[ind["level"]]
        print(f"\n{ind['id']}  ({ind['dataset']}, NUTS {ind['level']}, {len(want)} regions on the map)")
        for year in sorted(series):
            have = len(want & set(series[year]))
            mark = "  <- target" if year == ind["year"] else ""
            print(f"  {year}: {have:5d} / {len(want)}{mark}")
        values = series.get(ind["year"], {})
        missing = collections.Counter(g[:2] for g in want - set(values))
        if missing:
            print("  missing in target year by country:", dict(sorted(missing.items())))
        v = sorted(values[g] for g in want if g in values)
        if len(v) > 2:
            n, mu, sd = len(v), st.mean(v), st.pstdev(v)
            skew = sum((x - mu) ** 3 for x in v) / n / sd ** 3 if sd else 0
            print(f"  min {v[0]:.1f}  p25 {v[n // 4]:.1f}  median {v[n // 2]:.1f}  p75 {v[3 * n // 4]:.1f}"
                  f"  max {v[-1]:.1f}  mean {mu:.1f}  sd {sd:.1f}  skew {skew:.2f}")


if __name__ == "__main__":
    main()
