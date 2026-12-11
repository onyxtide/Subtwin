#!/usr/bin/env python3
"""Adds to the two ruler fonts (fonts/anchor-wide.ttf, fonts/anchor-narrow.ttf)
every letter that a PROBE string in fonts.js uses and they do not map yet.

The rulers are blank fonts: every glyph is empty, 1000 units wide in the wide
one and 100 in the narrow one. fonts.js puts a candidate font first and a ruler
second, so any letter the candidate cannot draw falls to the ruler, and the
line measures differently under the two rulers. That only works for letters the
rulers themselves carry, so a new language's PROBE string needs this run.

Usage: python3 tools/build-anchor-fonts.py   (needs node and fontTools)
tools/test-integrity.js checks that nothing is missing.
"""
import json
import os
import subprocess
import sys

from fontTools.ttLib import TTFont
from fontTools.ttLib.tables._g_l_y_f import Glyph

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
JS = "const m = require('./fonts.js'); const P = (m.YTDS_FONTS || globalThis.YTDS_FONTS).PROBE; " \
     "const s = new Set(); for (const k in P) for (const ch of P[k]) s.add(ch.codePointAt(0)); " \
     "console.log(JSON.stringify([...s]))"
cps = json.loads(subprocess.check_output(["node", "-e", JS], cwd=ROOT))

for name in ("wide", "narrow"):
    path = os.path.join(ROOT, "fonts", "anchor-%s.ttf" % name)
    font = TTFont(path)
    cmap = font.getBestCmap()
    missing = sorted(cp for cp in cps if cp not in cmap)
    if not missing:
        print(name, "already complete")
        continue
    order = font.getGlyphOrder()
    advance = font["hmtx"].metrics[order[-1]][0]
    for cp in missing:
        g = "uni%04X" % cp if cp <= 0xFFFF else "u%05X" % cp
        order.append(g)
        font["glyf"].glyphs[g] = Glyph()
        font["hmtx"].metrics[g] = (advance, 0)
        for table in font["cmap"].tables:
            if table.isUnicode():
                table.cmap[cp] = g
    font.setGlyphOrder(order)
    font["maxp"].numGlyphs = len(order)
    font.save(path)
    print(name, "added", len(missing), "letters, advance", advance)
sys.exit(0)
