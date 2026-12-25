// sites/common/subtext.js: shared subtitle text rules, loaded in BOTH worlds
// (MAIN, before a site's inject.js; and the content-script world, before
// subparse.js and content.js). One copy of: language-code matching, line-wrap
// joining, entity decoding, cue markup stripping (ruby readings included) and
// the WebVTT/SRT and ASS readers, so the three sites and the reader's own
// files cannot drift apart again.
//
// NEVER throw into the page.
(() => {
  "use strict";
  if (globalThis.__dsSubText) return;

  // ---- language codes ------------------------------------------------------
  // Legacy and alternate codes the sites (and browsers) still hand out.
  const ALIAS = { iw: "he", in: "id", ji: "yi", jw: "jv", nb: "no", nn: "no", tl: "fil", mo: "ro", sh: "sr" };
  // zh-*: the script decides, not the region. Bare "zh" stays "zh".
  function langNorm(c) {
    c = String(c || "").trim().toLowerCase().replace(/_/g, "-");
    if (!c) return "";
    if (/^zh-(?:.*-)?(?:hans|cn|sg|my)(?:-|$)/.test(c)) return "zh-hans";
    if (/^zh-(?:.*-)?(?:hant|tw|hk|mo)(?:-|$)/.test(c)) return "zh-hant";
    if (c === "cmn" || c === "zh-cmn") return "zh";
    const parts = c.split("-");
    if (ALIAS[parts[0]]) parts[0] = ALIAS[parts[0]];
    return parts.join("-");
  }
  const langBase = (c) => langNorm(c).split("-")[0];
  // "Would translating track -> target change anything?" Regions of one
  // language are a no-op, but the two Chinese scripts are a real conversion.
  function isSameLang(track, target) {
    const a = langNorm(track), b = langNorm(target);
    if (!a || !b) return false;
    if (a === b) return true;
    if (a.split("-")[0] !== b.split("-")[0]) return false;
    return a.split("-")[0] !== "zh";
  }
  // "Is this track in that language?" (the learning language question):
  // Traditional and Simplified Chinese are both Chinese here.
  function isLangOf(track, lang) {
    const a = langBase(track), b = langBase(lang);
    return !!a && a === b;
  }

  // ---- which language a line is in -------------------------------------------
  // For lines read off the screen, where nothing says it. The writing system
  // answers for most languages; those that share one are told apart by the
  // browser's own detector (content.js), which needs a few words.
  const WRITING = [
    ["el", /\p{Script=Greek}/u, "el"],
    ["kana", /[\p{Script=Hiragana}\p{Script=Katakana}]/u, "ja"],
    ["han", /\p{Script=Han}/u, "zh ja yue"],
    ["hang", /\p{Script=Hangul}/u, "ko"],
    ["cyrl", /\p{Script=Cyrillic}/u, "ru uk bg be sr mk kk ky mn tg"],
    ["arab", /\p{Script=Arabic}/u, "ar fa ur ps ug sd ckb"],
    ["hebr", /\p{Script=Hebrew}/u, "he yi"],
    ["deva", /\p{Script=Devanagari}/u, "hi mr ne sa"],
    ["beng", /\p{Script=Bengali}/u, "bn as"],
    ["ethi", /\p{Script=Ethiopic}/u, "am ti"],
    ["taml", /\p{Script=Tamil}/u, "ta"], ["telu", /\p{Script=Telugu}/u, "te"],
    ["knda", /\p{Script=Kannada}/u, "kn"], ["mlym", /\p{Script=Malayalam}/u, "ml"],
    ["gujr", /\p{Script=Gujarati}/u, "gu"], ["guru", /\p{Script=Gurmukhi}/u, "pa"],
    ["orya", /\p{Script=Oriya}/u, "or"], ["sinh", /\p{Script=Sinhala}/u, "si"],
    ["thai", /\p{Script=Thai}/u, "th"], ["laoo", /\p{Script=Lao}/u, "lo"],
    ["khmr", /\p{Script=Khmer}/u, "km"], ["mymr", /\p{Script=Myanmar}/u, "my"],
    ["tibt", /\p{Script=Tibetan}/u, "bo"],
    ["geor", /\p{Script=Georgian}/u, "ka"], ["armn", /\p{Script=Armenian}/u, "hy"],
    ["latn", /\p{Script=Latin}/u, ""],
  ].map(([id, re, langs]) => ({ id, re, langs: langs ? langs.split(" ") : [] }));
  // { script, letters, langs }: the writing most of the line's letters are in,
  // how many there are, and the languages written in it ([] for Latin: too many
  // to list). null for a line without letters.
  function writingOf(text) {
    const n = Object.create(null);
    let all = 0;
    for (const ch of String(text || "")) {
      const w = WRITING.find((x) => x.re.test(ch));
      if (w) { n[w.id] = (n[w.id] || 0) + 1; all++; }
    }
    if (!all) return null;
    // Japanese is kanji with kana between; one kana among Han letters is enough.
    if (n.kana && n.han) { n.kana += n.han; n.han = 0; }
    const top = WRITING.reduce((a, b) => ((n[b.id] || 0) > (n[a.id] || 0) ? b : a));
    // Only Han characters: Chinese (a Japanese line without any kana is rare).
    const langs = top.id === "han" ? ["zh"] : top.langs;
    return { script: top.id, letters: n[top.id], langs };
  }
  // Is this language written in that script? Unknown codes count as Latin.
  function writtenIn(lang, script) {
    const b = langBase(lang);
    const own = WRITING.filter((w) => w.langs.indexOf(b) >= 0).map((w) => w.id);
    if (b === "sr" || !own.length) own.push("latn");
    return own.indexOf(script) >= 0;
  }

  // ---- line text -----------------------------------------------------------
  // Scripts written without spaces between words: a wrapped line joins with
  // nothing in between. Code points, not UTF-16 halves (Extension B-G Han).
  const NOSPACE = /[฀-໿ༀ-࿿က-႟ក-៿　-ヿ㐀-䶿一-鿿豈-﫿＀-￯\u{20000}-\u{3134F}]/u;
  function lastChar(s) { const a = Array.from(s); return a[a.length - 1] || ""; }
  function firstChar(s) { const c = s.codePointAt(0); return c === undefined ? "" : String.fromCodePoint(c); }
  function joinText(a, b) {
    if (!a) return b;
    if (!b) return a;
    if (NOSPACE.test(lastChar(a)) && NOSPACE.test(firstChar(b))) return a + b;
    return a + " " + b;
  }
  function cleanLine(raw) {
    return String(raw || "").split("\n").map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean).reduce(joinText, "");
  }
  // Two speakers at the same moment are two lines on screen. They join with a
  // space (never fused, which Chinese and Japanese lines were), and a line is
  // dropped only when it is EXACTLY one already there, not when it happens to
  // be part of one ("No" under "No way").
  function joinSpeakers(parts) {
    const seen = [];
    for (const p of parts) if (p && seen.indexOf(p) < 0) seen.push(p);
    return seen.join(" ");
  }
  const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", lrm: "", rlm: "", zwj: "‍", zwnj: "‌" };
  // One pass, so "&amp;lt;" stays "&lt;" (text), as the author wrote it.
  function decode(s) {
    return String(s || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === "#") {
        const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return n > 0 && n <= 0x10FFFF && !(n >= 0xD800 && n <= 0xDFFF) ? String.fromCodePoint(n) : m;
      }
      const v = NAMED[e.toLowerCase()];
      return v === undefined ? m : v;
    });
  }
  // WebVTT/SRT cue markup: ruby readings (<rt>, <rp>) go WITH their text,
  // so 東京<rt>とうきょう</rt> reads 東京; then real tags (a letter after "<",
  // or a "<00:01.000>" timestamp) and ASS-style {\an8} overrides. A bare
  // "x < 5" in a line is text and stays.
  function stripCueMarkup(s) {
    return String(s || "")
      .replace(/<rt(?:\s[^<>]*)?>[\s\S]*?<\/rt\s*>/gi, "")
      .replace(/<rp(?:\s[^<>]*)?>[\s\S]*?<\/rp\s*>/gi, "")
      .replace(/<\/?[A-Za-z][^<>]*>|<\d[\d:.]*>/g, "")
      .replace(/\{\\[^}]*\}/g, "");
  }

  // ---- WebVTT and SRT --------------------------------------------------------
  function timedTime(v) {
    const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/.exec(String(v).trim());
    if (!m) return NaN;
    return ((+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3])) * 1000 + (+m[4].padEnd(3, "0"));
  }
  function mergeSameTime(list) {
    const byTime = new Map(), out = [];
    for (const c of list) {
      const key = c.start + "|" + c.dur;
      const had = byTime.get(key);
      if (had) had.parts.push(c.text);
      else { const m = { c, parts: [c.text] }; byTime.set(key, m); out.push(m); }
    }
    return out.map((m) => Object.assign(m.c, { text: joinSpeakers(m.parts) }));
  }
  function parseTimed(text) {
    const out = [];
    const body = String(text || "").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
    for (const blk of body.split(/\n[ \t]*\n+/)) {
      const lines = blk.split("\n");
      while (lines.length && !lines[0].trim()) lines.shift();
      // WebVTT comment, style and region blocks are not cues, even when a
      // commented-out cue inside one carries an arrow.
      if (/^(NOTE|STYLE|REGION)(\s|$)/.test(lines[0] || "")) continue;
      const i = lines.findIndex((l) => l.indexOf("-->") >= 0);
      if (i < 0) continue;
      const [a, b] = lines[i].split("-->");
      const s = timedTime(a), e = timedTime(b);
      if (!isFinite(s) || !isFinite(e)) continue;
      const t = cleanLine(decode(stripCueMarkup(lines.slice(i + 1).join("\n"))));
      if (t) out.push({ start: Math.round(s), dur: Math.max(0, Math.round(e - s)), text: t, lastOff: Math.round(s) });
    }
    return mergeSameTime(out);
  }

  // ---- ASS / SSA -------------------------------------------------------------
  function assTime(s) {
    const m = /^(\d+):(\d{1,2}):(\d{1,2})(?:[.:](\d+))?/.exec(String(s || "").trim());
    if (!m) return NaN;
    return ((+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (m[4] ? parseFloat("0." + m[4]) : 0)) * 1000;
  }
  // Dialogue only: typesetting (signs placed with \pos/\move, vector drawings,
  // styles named for signs) is part of the picture, not the speech.
  const SIGN_STYLE = /sign|typeset|^ts\b|title|logo|caption box/i;
  // "Subtitle", "MainSubtitle", "EN_Subtitles" hold the dialogue, and "Design"
  // is not a sign: taken out before the test, or every line of such a file
  // was dropped as a sign.
  const isSignStyle = (style) => SIGN_STYLE.test(String(style || "").trim()
    .replace(/sub[\s_-]?titles?/ig, " ").replace(/design/ig, " ").trim());
  // Karaoke templates and effect code lines are scripts for the renderer.
  const FX_EFFECT = /^(?:template|code|fx|karaoke)\b/i;
  function parseAss(text) {
    let inEvents = false, fmt = null;
    const byTime = new Map(), order = [];
    for (const line of String(text || "").replace(/\r\n?/g, "\n").split("\n")) {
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
      // Placement and drawing commands only count inside {...} override blocks.
      const tags = (raw.match(/\{[^}]*\}/g) || []).join("");
      if (/\\(?:pos|move)\s*\(|\\p[1-9]/.test(tags)) continue;
      if (isSignStyle(get("style"))) continue;
      if (FX_EFFECT.test(get("effect").trim())) continue;
      const s = assTime(get("start")), e = assTime(get("end"));
      if (!isFinite(s) || !isFinite(e)) continue;
      const t = cleanLine(raw.replace(/\{[^}]*\}/g, "").replace(/\\[Nn]/g, "\n").replace(/\\h/g, " "));
      if (!t) continue;
      const key = Math.round(s) + "|" + Math.round(e);
      const had = byTime.get(key);
      if (had) had.parts.push(t);
      else { const c = { s, e, parts: [t] }; byTime.set(key, c); order.push(c); }
    }
    order.sort((a, b) => a.s - b.s);
    return order.map((c) => ({ start: Math.round(c.s), dur: Math.max(0, Math.round(c.e - c.s)), text: joinSpeakers(c.parts), lastOff: Math.round(c.s) }));
  }

  const api = Object.freeze({
    langNorm, langBase, isSameLang, isLangOf, writingOf, writtenIn,
    joinText, cleanLine, joinSpeakers, decode, stripCueMarkup,
    parseTimed, parseAss, isSignStyle,
  });
  try {
    Object.defineProperty(globalThis, "__dsSubText", { value: api, writable: false, configurable: false });
  } catch (_e) { /* already defined: keep the first */ }
})();
