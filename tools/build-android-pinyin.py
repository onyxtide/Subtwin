#!/usr/bin/env python3
"""Build the Android app's word list for pinyin and segmentation.

Reads the extension's bundled dictionary shards (vendor/zhdict, built from
CC-CEDICT, CC BY-SA 4.0) and writes one tab-separated line per word:
    word<TAB>pinyin<TAB>short gloss
Traditional forms point to the same entry as their simplified form.

usage: python3 tools/build-android-pinyin.py vendor/zhdict android/app/src/main/assets/zh_words.tsv
"""
import glob, json, os, re, sys

CEDICT_REF = re.compile(r"([^\s|\[\],;/]+)\|([^\s\[\],;/]+)")   # trad|simp
CEDICT_PY = re.compile(r"\[[a-zA-Z0-9: ]+\]")                     # [zhong4]


def short_gloss(gloss, limit=70):
    """First senses of a CC-CEDICT gloss, readable: no trad|simp pairs, no [pin1yin2],
    cut at a sense or word boundary instead of mid-word."""
    g = CEDICT_REF.sub(lambda m: m.group(2), gloss)
    g = CEDICT_PY.sub("", g).replace("\t", " ")
    senses = [x.strip() for x in g.split("/") if x.strip()]
    out = ""
    for x in senses:
        cand = x if not out else out + "; " + x
        if len(cand) > limit:
            break
        out = cand
    if not out and senses:
        first = senses[0]
        cut = first[:limit].rsplit(" ", 1)[0]
        out = cut.rstrip(",;:( ") + "..."
    return out


# Single characters whose everyday reading is not the one with the most senses.
EVERYDAY = {"了": "le", "着": "zhe", "得": "de", "重": "zhòng", "长": "cháng", "長": "cháng",
            "过": "guò", "過": "guò", "么": "me", "麼": "me", "吗": "ma", "嗎": "ma", "呢": "ne",
            "吧": "ba", "啊": "a", "们": "men", "們": "men", "子": "zǐ", "看": "kàn", "要": "yào"}


def pick(entries, word=""):
    want = EVERYDAY.get(word)
    if want:
        for e in entries:
            if e[0] == want:
                return e
    # Prefer a lower-case reading (common word) over a proper noun, and among
    # those the reading with the most senses: for 行 that is xíng, not háng.
    common = [e for e in entries if e[0][:1].islower()]
    if not common:
        return entries[0]
    return max(common, key=lambda e: len(e[1].split("/")))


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
                words[w] = pick(v, w)
    for t, s in aliases.items():
        if s in words and t not in words:
            words[t] = words[s]
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        for w in sorted(words):
            py, gloss = words[w]
            gloss = short_gloss(gloss)
            f.write(f"{w}\t{py}\t{gloss}\n")
    print(len(words), "words")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
