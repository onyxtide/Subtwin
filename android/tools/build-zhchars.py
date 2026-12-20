# Builds app/src/main/assets/zh_chars.tsv from the extension's vendor/zhdict shards:
# one line per character: char, meaning, decomposition, radical, etymology type,
# hint, phonetic part, semantic part. Data: Make Me a Hanzi (LGPL-3.0+) via
# tools/build-zhdict.py. Run from the repo root: python3 android/tools/build-zhchars.py
import glob, json, os
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
rows = {}
for f in glob.glob(os.path.join(root, "vendor", "zhdict", "*.json")):
    for ch, v in json.load(open(f, encoding="utf-8"))["c"].items():
        cols = [(x if isinstance(x, str) else "").replace("\t", " ").replace("\n", " ") for x in v]
        rows[ch] = "\t".join([ch] + (cols + [""] * 7)[:7])
out = os.path.join(root, "android", "app", "src", "main", "assets", "zh_chars.tsv")
with open(out, "w", encoding="utf-8") as fh:
    fh.write("\n".join(rows[k] for k in sorted(rows)) + "\n")
print(len(rows), "characters ->", out)
