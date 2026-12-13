#!/usr/bin/env python3
"""Build the Android app's word list for pinyin and segmentation.

Reads the extension's bundled dictionary shards (vendor/zhdict, built from
CC-CEDICT, CC BY-SA 4.0) and writes one tab-separated line per word:
    word<TAB>pinyin<TAB>short gloss
Traditional forms point to the same entry as their simplified form.

usage: python3 tools/build-android-pinyin.py vendor/zhdict android/app/src/main/assets/zh_words.tsv
"""
import glob, json, os, sys


def pick(entries):
    # Prefer a lower-case reading (common word) over a proper noun.
    for py, gloss in entries:
        if py[:1].islower():
            return py, gloss
    return entries[0]


def main(src, out):
    words = {}
    aliases = {}
    for path in glob.glob(os.path.join(src, "*.json")):
        with open(path, encoding="utf-8") as f:
            data = json.load(f).get("w", {})
        for w, v in data.items():
            if isinstance(v, str):
                aliases[w] = v
            elif v:
                words[w] = pick(v)
    for t, s in aliases.items():
        if s in words and t not in words:
            words[t] = words[s]
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        for w in sorted(words):
            py, gloss = words[w]
            gloss = gloss.split("/")[0].replace("\t", " ")[:60]
            f.write(f"{w}\t{py}\t{gloss}\n")
    print(len(words), "words")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
