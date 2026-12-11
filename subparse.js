// subparse.js: subtitle files of the reader's own (SRT, WebVTT, ASS/SSA) to
// the cue shape every adapter posts: { start, dur, text, lastOff } in ms.
// Content-script side; the Crunchyroll page script keeps its own copy of the
// ASS/VTT readers because it runs in the page's world.
(function () {
  "use strict";
  const CJK = /[　-ヿ㐀-鿿豈-﫿＀-￯]/;
  function joinText(a, b) {
    if (!a) return b;
    if (!b) return a;
    if (CJK.test(a.slice(-1)) && CJK.test(b.charAt(0))) return a + b;
    return a + " " + b;
  }
  function cleanLine(raw) {
    return raw.split("\n").map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean).reduce(joinText, "");
  }
  function decode(s) {
    return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  }

  // SRT and WebVTT share the shape: blocks of "start --> end" then text.
  function timeOf(v) {
    const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/.exec(String(v).trim());
    if (!m) return NaN;
    return ((+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3])) * 1000 + (+m[4].padEnd(3, "0"));
  }
  function parseTimed(text) {
    const out = [];
    for (const blk of String(text).split(/\n[ \t]*\n+/)) {
      const lines = blk.split("\n");
      const i = lines.findIndex((l) => l.indexOf("-->") >= 0);
      if (i < 0) continue;
      const [a, b] = lines[i].split("-->");
      const s = timeOf(a), e = timeOf(b);
      if (!isFinite(s) || !isFinite(e)) continue;
      const t = cleanLine(decode(lines.slice(i + 1).join("\n")
        .replace(/<[^>]+>/g, "").replace(/\{\\[^}]*\}/g, "")));
      if (t) out.push({ start: Math.round(s), dur: Math.max(0, Math.round(e - s)), text: t, lastOff: Math.round(s) });
    }
    return out;
  }

  function assTime(s) {
    const m = /^(\d+):(\d{1,2}):(\d{1,2})(?:[.:](\d+))?/.exec(String(s || "").trim());
    if (!m) return NaN;
    return ((+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (m[4] ? parseFloat("0." + m[4]) : 0)) * 1000;
  }
  // Dialogue only: typesetting (signs placed with \pos/\move, drawings, styles
  // named for signs) is part of the picture, not the speech.
  const SIGN_STYLE = /sign|typeset|^ts\b|title|logo|caption box/i;
  // "Subtitle", "MainSubtitle", "EN_Subtitles" hold the dialogue, and "Design"
  // is not a sign: taken out before the test, or every line of such a file
  // was dropped as a sign.
  const isSignStyle = (style) => SIGN_STYLE.test(String(style || "").trim()
    .replace(/sub[\s_-]?titles?/ig, " ").replace(/design/ig, " ").trim());
  function parseAss(text) {
    let inEvents = false, fmt = null;
    const byTime = new Map(), order = [];
    for (const line of String(text).split("\n")) {
      const sec = /^\s*\[(.+)\]\s*$/.exec(line);
      if (sec) { inEvents = /events/i.test(sec[1]); fmt = null; continue; }
      if (!inEvents) continue;
      if (/^Format:/i.test(line)) {
        fmt = line.slice(line.indexOf(":") + 1).split(",").map((s) => s.trim().toLowerCase());
        continue;
      }
      if (!/^Dialogue:/i.test(line)) continue;
      const f = fmt || ["layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text"];
      const body = line.slice(line.indexOf(":") + 1);
      const parts = [];
      let i = 0;
      for (let k = 0; k < f.length - 1; k++) {
        const j = body.indexOf(",", i);
        if (j < 0) break;
        parts.push(body.slice(i, j)); i = j + 1;
      }
      parts.push(body.slice(i));
      const get = (name) => { const k = f.indexOf(name); return k >= 0 ? (parts[k] || "") : ""; };
      const raw = get("text");
      if (/\\(pos|move)\b|\\p[1-9]/.test(raw)) continue;
      if (isSignStyle(get("style"))) continue;
      const s = assTime(get("start")), e = assTime(get("end"));
      if (!isFinite(s) || !isFinite(e)) continue;
      const t = cleanLine(raw.replace(/\{[^}]*\}/g, "").replace(/\\[Nn]/g, "\n").replace(/\\h/g, " "));
      if (!t) continue;
      const key = Math.round(s) + "|" + Math.round(e);
      if (byTime.has(key)) {
        const c = byTime.get(key);
        if (c.text.indexOf(t) < 0) c.text = joinText(c.text, t);
      } else { const c = { s, e, text: t }; byTime.set(key, c); order.push(c); }
    }
    order.sort((a, b) => a.s - b.s);
    return order.map((c) => ({ start: Math.round(c.s), dur: Math.max(0, Math.round(c.e - c.s)), text: c.text, lastOff: Math.round(c.s) }));
  }

  function parse(text, name) {
    const h = String(text || "").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
    const isAss = /\.(ass|ssa)$/i.test(name || "") || /^\s*\[Script Info\]/i.test(h);
    const cues = isAss ? parseAss(h) : parseTimed(h);
    cues.sort((a, b) => a.start - b.start);
    return cues;
  }

  globalThis.DS_SUBPARSE = { parse };
})();
