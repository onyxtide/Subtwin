#!/usr/bin/env python3
"""Add or update UI strings in every _locales/<lang>/messages.json.

    python3 tools/i18n-add.py strings.json

strings.json: {"key": {"description": "...", "en": "...", "el": "...", ...}, ...}
A locale without its own text gets the English one (chrome.i18n would fall
back to it anyway; writing it keeps every file complete). Keys that already
exist are rewritten in place, new ones are appended. No em dashes allowed.
"""
import json, os, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "_locales")


def entry(key, msg, desc):
    body = {"message": msg}
    if desc:
        body["description"] = desc
    return json.dumps({key: body}, ensure_ascii=False, indent=2)[2:-2]


def main(path):
    with open(path, encoding="utf-8") as f:
        strings = json.load(f)
    for k, v in strings.items():
        for lang, msg in v.items():
            if lang != "description" and (chr(0x2014) in msg or " " + chr(0x2013) + " " in msg):
                sys.exit(f"em dash in {k}/{lang}")
    for lang in sorted(os.listdir(ROOT)):
        p = os.path.join(ROOT, lang, "messages.json")
        with open(p, encoding="utf-8") as f:
            data = json.load(f)
        for k, v in strings.items():
            msg = v.get(lang) or v.get(lang.split("_")[0]) or v["en"]
            desc = v.get("description", "") if lang == "en" else ""
            if k in data:
                data[k]["message"] = msg
            else:
                data[k] = {"message": msg}
                if desc:
                    data[k]["description"] = desc
        with open(p, "w", encoding="utf-8") as f:
            f.write(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    print(f"{len(strings)} keys x {len(os.listdir(ROOT))} locales")


if __name__ == "__main__":
    main(sys.argv[1])
