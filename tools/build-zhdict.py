#!/usr/bin/env python3
"""Build the bundled Chinese dictionary shards used by the word card.

Inputs (not stored in the repo, pass their paths):
  cedict.json      CC-CEDICT as JSON (npm package "cedict-json"), CC BY-SA 4.0
  dictionary.txt   Make Me a Hanzi character data (skishore/makemeahanzi), LGPL-3.0+

Output: vendor/zhdict/<n>.json, n = (first code point of the key) % SHARDS.
Each shard is {"w": {word: [[pinyin, "def/def"], ...] or "simplified form"},
               "c": {char: [definition, decomposition, radical, etym_type, hint,
                            phonetic, semantic]}}
A traditional form maps to its simplified form (a string), which holds the entries.

usage: python3 tools/build-zhdict.py cedict.json dictionary.txt vendor/zhdict
"""
import json, os, re, sys

SHARDS = 64
VARIANT = re.compile(r"^(?:\w+ )?variant of ", re.I)
TONES = {"a": "āáǎà", "e": "ēéěè", "i": "īíǐì", "o": "ōóǒò", "u": "ūúǔù", "ü": "ǖǘǚǜ"}


def mark_syllable(s):
    m = re.fullmatch(r"([A-Za-zü:]+)([1-5])", s)
    if not m:
        return s.replace("u:", "ü").replace("U:", "Ü")
    body, tone = m.group(1).replace("u:", "ü").replace("U:", "Ü"), int(m.group(2))
    if tone == 5:
        return body
    low = body.lower()
    if "a" in low:
        i = low.index("a")
    elif "e" in low:
        i = low.index("e")
    elif "ou" in low:
        i = low.index("o")
    else:
        i = max(low.rfind(v) for v in "aeiouü")
        if i < 0:
            return body
    ch = low[i]
    rep = TONES[ch][tone - 1]
    if body[i].isupper():
        rep = rep.upper()
    return body[:i] + rep + body[i + 1:]


def mark(pinyin):
    return " ".join(mark_syllable(s) for s in pinyin.split())


def is_cjk_word(w):
    return any("㐀" <= ch <= "鿿" or "\U00020000" <= ch <= "\U0002ffff" for ch in w) \
        and not re.search(r"[A-Za-z0-9]", w)


EM, EN = chr(0x2014), chr(0x2013)
DASH = re.compile(r"\s+[" + EM + EN + r"]\s+")


def shard_of(key):
    return ord(key[0]) % SHARDS


def main(cedict_path, mmah_path, out_dir):
    shards = [{"w": {}, "c": {}} for _ in range(SHARDS)]
    with open(cedict_path, encoding="utf-8") as f:
        entries = json.load(f)
    n = 0
    for e in entries:
        simp, trad = e["simplified"], e["traditional"]
        if not is_cjk_word(simp):
            continue
        defs = [d for d in e["english"] if d]
        if not defs:
            continue
        # 眎 -> 视 "variant of 視": a variant spelling that shares the
        # simplified form would bury that form's real senses; the traditional
        # pointer below still leads 眎 to 视.
        if trad != simp and all(VARIANT.match(d) for d in defs):
            tw = shards[shard_of(trad)]["w"]
            if trad not in tw:
                tw[trad] = simp
            continue
        py = mark(e["pinyin"])
        # No em dashes anywhere in Subtwin's text (tools/check-text.js).
        joined = DASH.sub(": ", "/".join(defs)).replace(EM, ", ")
        bucket = shards[shard_of(simp)]["w"].setdefault(simp, [])
        if not isinstance(bucket, list):          # was only a traditional pointer
            bucket = shards[shard_of(simp)]["w"][simp] = []
        row = [py, joined]
        if row not in bucket:
            bucket.append(row)
        if trad != simp:
            tw = shards[shard_of(trad)]["w"]
            if trad not in tw:
                tw[trad] = simp                   # pointer: look the word up as simp
        n += 1
    # A traditional character that CC-CEDICT also lists as its own "variant of"
    # headword (視: "variant of 视") would hide its real entries: point it at
    # its simplified form instead.
    for e in entries:
        simp, trad = e["simplified"], e["traditional"]
        if trad == simp or not is_cjk_word(trad):
            continue
        tw = shards[shard_of(trad)]["w"]
        rows = tw.get(trad)
        if isinstance(rows, list) and rows and all(
                all(VARIANT.match(d) for d in r[1].split("/")) for r in rows):
            tw[trad] = simp
    m = 0
    with open(mmah_path, encoding="utf-8") as f:
        for line in f:
            d = json.loads(line)
            ch = d["character"]
            et = d.get("etymology") or {}
            row = [d.get("definition") or "", d.get("decomposition") or "", d.get("radical") or "",
                   et.get("type") or "", et.get("hint") or "", et.get("phonetic") or "",
                   et.get("semantic") or ""]
            while row and not row[-1]:
                row.pop()
            shards[shard_of(ch)]["c"][ch] = row
            m += 1
    # A traditional pointer must lead to a simplified form that has entries of
    # its own: 841 of them did not (一塊兒 -> 一块儿), and the card then showed
    # nothing for a word whose shorter form it knew. Drop those.
    dropped = 0
    for s in shards:
        for k in [k for k, v in s["w"].items() if isinstance(v, str)]:
            target = shards[shard_of(s["w"][k])]["w"].get(s["w"][k])
            if not isinstance(target, list):
                del s["w"][k]
                dropped += 1
    print(f"dropped {dropped} traditional pointers with no target")
    os.makedirs(out_dir, exist_ok=True)
    total = 0
    for i, s in enumerate(shards):
        p = os.path.join(out_dir, f"{i}.json")
        with open(p, "w", encoding="utf-8") as f:
            json.dump(s, f, ensure_ascii=False, separators=(",", ":"))
        total += os.path.getsize(p)
    print(f"{n} CC-CEDICT entries, {m} characters, {SHARDS} shards, {total // 1024} KiB")


if __name__ == "__main__":
    main(*sys.argv[1:4])
