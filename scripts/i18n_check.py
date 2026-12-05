"""List translation keys that are missing (or obsolete) in de.json / ru.json
compared with en.json.   Run:  python3 scripts/i18n_check.py

Keys that are not meant to be translated (method ids, reference lists,
bibliographic entries) are skipped; they always come from en.json."""
import json
import re
from pathlib import Path

DIR = Path(__file__).resolve().parent.parent / "site" / "i18n"

NOT_TRANSLATED = [
    r"^meta\.",
    r"^indicators\.[^.]+\.suggested$",  # method id, e.g. "quantile"
    r"^methods\.[^.]+\.refs$",          # list of reference keys
    r"^refs\.",                         # citations stay in their original language
]


def translatable(key):
    return not any(re.search(p, key) for p in NOT_TRANSLATED)


def keys(d, prefix=""):
    out = {}
    for k, v in d.items():
        p = f"{prefix}{k}"
        if isinstance(v, dict):
            out.update(keys(v, p + "."))
        else:
            out[p] = v
    return out


en = {k: v for k, v in keys(json.load(open(DIR / "en.json", encoding="utf-8"))).items() if translatable(k)}
for lang in ("de", "ru"):
    other = keys(json.load(open(DIR / f"{lang}.json", encoding="utf-8")))
    missing = [k for k in en if k not in other]
    # plural forms differ by language (RU needs one/few/many), so extra plural keys are fine
    extra = [k for k in other if translatable(k) and k not in en and not re.search(r"\.(zero|one|two|few|many)$", k)]
    print(f"{lang}: {len(en) - len(missing)}/{len(en)} keys translated")
    for k in missing:
        print("   missing ", k)
    for k in extra:
        print("   obsolete", k)
