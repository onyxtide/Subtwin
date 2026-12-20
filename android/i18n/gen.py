# Builds app/src/main/res/values-<lang>/strings.xml from i18n/<lang>.txt (key|text per line).
# English (values/) and Greek (values-el/) are edited by hand. Add a new key to every .txt, then run:
#   python3 android/i18n/gen.py
import re, sys, os
res = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app", "src", "main", "res")
en = open(f"{res}/values/strings.xml").read()
keys = [k for k, attrs in re.findall(r'<string name="([^"]+)"([^>]*)>', en) if 'translatable="false"' not in attrs]
COPY = {"pair_row", "percent_value", "text_size_value", "test_result"}
enval = dict(re.findall(r'<string name="([^"]+)"[^>]*>(.*?)</string>', en, re.S))
DIRS = {"es": "values-es", "fr": "values-fr", "de": "values-de", "it": "values-it", "pt": "values-pt", "ru": "values-ru",
        "ja": "values-ja", "ko": "values-ko", "zh-CN": "values-zh-rCN", "tr": "values-tr",
        # The extension's other languages (0.9.0). A first pass by machine translation, to be improved.
        "bg": "values-bg", "bn": "values-bn", "ca": "values-ca", "cs": "values-cs", "da": "values-da", "et": "values-et",
        "fi": "values-fi", "fil": "values-tl", "hi": "values-hi", "hr": "values-hr", "hu": "values-hu", "id": "values-in",
        "lt": "values-lt", "lv": "values-lv", "mr": "values-mr", "ms": "values-ms", "nl": "values-nl", "no": "values-nb",
        "pl": "values-pl", "pt-PT": "values-pt-rPT", "ro": "values-ro", "sk": "values-sk", "sl": "values-sl",
        "sr": "values-sr", "sv": "values-sv", "sw": "values-sw", "ta": "values-ta", "te": "values-te", "th": "values-th",
        "uk": "values-uk", "vi": "values-vi", "zh-TW": "values-zh-rTW"}
def esc(v):
    return v.replace("&", "&amp;").replace("<", "&lt;").replace("'", "\\'").replace('"', '\\"')
ok = True
for lang, d in DIRS.items():
    p = os.path.join(os.path.dirname(os.path.abspath(__file__)), f"{lang}.txt")
    if not os.path.exists(p): continue
    tr = {}
    for line in open(p, encoding="utf-8"):
        line = line.rstrip("\n")
        if not line.strip(): continue
        k, v = line.split("|", 1)
        tr[k] = v
    missing = [k for k in keys if k not in COPY and k not in tr]
    extra = [k for k in tr if k not in keys]
    for k, v in tr.items():
        for ph in re.findall(r"%\d\$[sd]", enval.get(k, "")):
            if ph not in v: print(lang, "placeholder", k); ok = False
        if chr(0x2014) in v or (" " + chr(0x2013) + " ") in v: print(lang, "dash", k); ok = False
    if missing or extra: print(lang, "missing", missing, "extra", extra); ok = False
    out = ['<?xml version="1.0" encoding="utf-8"?>', "<resources>"]
    for k in keys:
        v = enval[k] if k in COPY else esc(tr.get(k, ""))
        if k not in COPY and k not in tr: continue
        out.append(f'    <string name="{k}">{v}</string>')
    out.append("</resources>")
    os.makedirs(f"{res}/{d}", exist_ok=True)
    open(f"{res}/{d}/strings.xml", "w", encoding="utf-8").write("\n".join(out) + "\n")
    print(lang, len(tr), "ok")
sys.exit(0 if ok else 1)
