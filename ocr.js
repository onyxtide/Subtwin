// ocr.js: isolated world, loaded before content.js on every site.
//
// Reads subtitles that are part of the picture itself (burned in: most of
// bilibili, many YouTube uploads, fan subs), where there is no subtitle track
// to read. Only the video's own frame is read, and only the strip of it where
// subtitles sit (the "read area", by default the lower quarter): the frame
// is copied from the <video> element into a canvas, so nothing else on the
// page (menus, comments, our own overlay, the player's controls) is ever in
// the picture. The strip is cleaned up here (bright text with a dark edge is
// kept, everything else is dropped), and only when it changed and held still
// for one look is it sent to the reader: Tesseract in the extension's
// offscreen page (offline, models downloaded once), or the reader's own AI
// model when they chose that.
//
// The image helpers at the top are pure functions, exported for
// tools/test-ocr.js.
(() => {
  "use strict";
  if (globalThis.DS_OCR) return;

  // ---- read area -------------------------------------------------------------
  // Fractions of the video frame. 0.72..0.98 high and 4%..96% wide covers
  // subtitles on most videos while leaving out corner logos and the
  // watermark many uploads carry in the top right.
  const DEFAULT_AREA = Object.freeze({ t: 0.72, b: 0.98, l: 0.04, r: 0.96 });
  function cleanArea(a) {
    const n = (x, d) => (typeof x === "number" && isFinite(x) ? Math.min(1, Math.max(0, x)) : d);
    const o = a && typeof a === "object" ? a : {};
    let t = n(o.t, DEFAULT_AREA.t), b = n(o.b, DEFAULT_AREA.b);
    let l = n(o.l, DEFAULT_AREA.l), r = n(o.r, DEFAULT_AREA.r);
    if (b - t < 0.05) { t = DEFAULT_AREA.t; b = DEFAULT_AREA.b; }
    if (r - l < 0.1) { l = DEFAULT_AREA.l; r = DEFAULT_AREA.r; }
    return { t, b, l, r };
  }

  // ---- languages ---------------------------------------------------------------
  // The extension's language codes to Tesseract's model names. A language
  // missing here cannot be read from the picture by the built-in reader (the
  // AI reader still can).
  const TESS = {
    "zh-CN": "chi_sim", "zh-SG": "chi_sim", zh: "chi_sim", "zh-TW": "chi_tra", "zh-HK": "chi_tra",
    yue: "chi_tra", ja: "jpn", ko: "kor", en: "eng", es: "spa", fr: "fra", de: "deu", it: "ita",
    pt: "por", "pt-BR": "por", "pt-PT": "por", ru: "rus", uk: "ukr", el: "ell", tr: "tur",
    pl: "pol", nl: "nld", sv: "swe", no: "nor", da: "dan", fi: "fin", cs: "ces", sk: "slk",
    sl: "slv", hr: "hrv", sr: "srp", bg: "bul", ro: "ron", hu: "hun", et: "est", lv: "lav",
    lt: "lit", ca: "cat", id: "ind", ms: "msa", vi: "vie", th: "tha", ar: "ara", he: "heb",
    hi: "hin", bn: "ben", mr: "mar", ta: "tam", te: "tel", fil: "tgl", sw: "swa", fa: "fas",
  };
  function tessLang(code) {
    if (!code) return "";
    if (TESS[code]) return TESS[code];
    const c = String(code).replace(/_/g, "-");
    if (TESS[c]) return TESS[c];
    if (/^zh-(?:.*-)?(?:hant|tw|hk|mo)/i.test(c)) return "chi_tra";
    if (/^zh/i.test(c)) return "chi_sim";
    return TESS[c.split("-")[0].toLowerCase()] || "";
  }
  const CJK_TESS = /^(chi_sim|chi_tra|jpn|kor)$/;
  // A reader language back to a language code ("chi_sim" -> "zh-CN"): the
  // first entry of the table above wins, so each gets its plain form.
  function langOfTess(t) {
    for (const k of Object.keys(TESS)) if (TESS[k] === t) return k;
    return "";
  }

  // ---- the image: which pixels are subtitle text --------------------------------
  // Subtitle text is bright (white, or the yellow some uploads use) and has a
  // dark edge: an outline, a shadow, or the black bar it sits on. Bright
  // things without a dark edge close by (sky, a white shirt, a lamp) are not
  // text. rgba: Uint8ClampedArray of w*h pixels.
  //
  // mode 0: white or yellow letters with a dark edge (most subtitles).
  // mode 1: letters of any strong colour (cyan, pink, green, orange) with a
  //         dark edge: variety shows and fan subs.
  // mode 2: dark letters with a light edge (black text, white outline).
  // The reader tries them in turn and keeps to the one that last found text.
  const MASK_MODES = 3;
  const MODE_WEIGHT = [1.3, 1, 0.7];
  function textMask(rgba, w, h, mode) {
    const n = w * h;
    const bright = new Uint8Array(n);
    const ii = new Int32Array((w + 1) * (h + 1));      // integral image of "dark"
    const m = mode | 0;
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4;
        const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
        const lum = (r * 299 + g * 587 + b * 114) / 1000;
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        let fg, edge;
        if (m === 2) { fg = lum <= 60; edge = lum >= 200 && mx - mn <= 60; }
        else if (m === 1) { fg = mx >= 150 && (mx - mn >= 70 || lum >= 170); edge = lum <= 70; }
        else { fg = (lum >= 185 && mx - mn <= 70) || (r >= 190 && g >= 165 && b <= 140); edge = lum <= 85; }
        if (fg) bright[y * w + x] = 1;
        if (edge) row++;
        ii[(y + 1) * (w + 1) + x + 1] = ii[y * (w + 1) + x + 1] + row;
      }
    }
    const R = Math.max(2, Math.round(h / 60));          // ~3 px at a 180 px strip
    const mask = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - R), y1 = Math.min(h, y + R + 1);
      for (let x = 0; x < w; x++) {
        if (!bright[y * w + x]) continue;
        const x0 = Math.max(0, x - R), x1 = Math.min(w, x + R + 1);
        const dark = ii[y1 * (w + 1) + x1] - ii[y0 * (w + 1) + x1] - ii[y1 * (w + 1) + x0] + ii[y0 * (w + 1) + x0];
        if (dark > 0) mask[y * w + x] = 1;
      }
    }
    // Then whole shapes: a letter is a small shape. One as tall as the
    // strip or half as wide (a lit edge of the scene) is not.
    const count = keepLetterShapes(mask, w, h);
    return { mask, count };
  }

  function keepLetterShapes(mask, w, h) {
    const n = w * h;
    const label = new Int32Array(n);
    const stack = new Int32Array(n);
    let next = 0, count = 0;
    const drop = [];
    for (let i0 = 0; i0 < n; i0++) {
      if (!mask[i0] || label[i0]) continue;
      next++;
      let sp = 0, area = 0;
      let minX = w, maxX = 0, minY = h, maxY = 0;
      stack[sp++] = i0; label[i0] = next;
      while (sp) {
        const i = stack[--sp];
        area++;
        const x = i % w, y = (i - x) / w;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (mask[j] && !label[j]) { label[j] = next; stack[sp++] = j; }
          }
        }
      }
      const bh = maxY - minY + 1, bw = maxX - minX + 1;
      const ok = area >= 3 && bh <= h * 0.7 && bw <= w * 0.5;
      if (ok) count += area; else drop.push(next);
    }
    if (drop.length) {
      const bad = new Uint8Array(next + 1);
      for (const k of drop) bad[k] = 1;
      for (let i = 0; i < n; i++) if (mask[i] && bad[label[i]]) mask[i] = 0;
    }
    return count;
  }

  // Rows that hold text: runs of rows with text pixels, kept when they are
  // line-sized. Returns the box around them (or null) and how many lines.
  function textBox(mask, w, h) {
    const rows = new Int32Array(h);
    for (let y = 0; y < h; y++) {
      let c = 0;
      for (let x = 0; x < w; x++) c += mask[y * w + x];
      rows[y] = c;
    }
    const minRow = Math.max(2, Math.round(w / 400));
    const runs = [];
    let s = -1, gap = 0;
    for (let y = 0; y <= h; y++) {
      const on = y < h && rows[y] >= minRow;
      if (on) { if (s < 0) s = y; gap = 0; continue; }
      if (s < 0) continue;
      if (y < h && ++gap <= 2) continue;               // small gaps inside a line
      const e = y - gap;
      runs.push([s, e]);
      s = -1; gap = 0;
    }
    const minH = Math.max(6, Math.round(h / 18)), maxH = Math.round(h * 0.8);
    const lines = runs.filter(([a, b]) => {
      const lh = b - a + 1;
      if (lh < minH || lh > maxH) return false;
      let c = 0;
      for (let y = a; y <= b; y++) c += rows[y];
      return c >= lh * 3;                               // a line, not a few stray dots
    });
    if (!lines.length) return null;
    const top = lines[0][0], bottom = lines[lines.length - 1][1];
    let left = w, right = -1;
    for (let y = top; y <= bottom; y++) {
      for (let x = 0; x < w; x++) {
        if (!mask[y * w + x]) continue;
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
    if (right < left) return null;
    const lineH = Math.round(lines.reduce((m, [a, b]) => m + (b - a + 1), 0) / lines.length);
    return { x: left, y: top, w: right - left + 1, h: bottom - top + 1, lines: lines.length, lineH };
  }

  // Where the subtitle line is, from the shapes in the mask. textBox above
  // takes every row with text pixels, which over a busy picture (cartoon
  // outlines, foliage, a fractal of lit edges) is the whole strip: the box
  // grew to the full width, Tesseract read the scene, and the line itself
  // was lost in it. Letters are different from scenery in one way that holds
  // for every script: they sit side by side on one band, at one height,
  // close together. So: take the shapes, chain those that share a band and
  // stand close, and keep the best chain (and a second line right above or
  // below it). Returns the box, a score, and a mask of just the chained
  // shapes (for the change fingerprint), or null.
  function findText(mask, w, h, dbg) {
    const n = w * h;
    const label = new Int32Array(n);
    const stack = new Int32Array(n);
    const comps = [];
    const sizeOf = [0];          // per shape: height, width (packed)
    let next = 0;
    for (let i0 = 0; i0 < n; i0++) {
      if (!mask[i0] || label[i0]) continue;
      next++;
      let sp = 0, area = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
      stack[sp++] = i0; label[i0] = next;
      while (sp) {
        const i = stack[--sp];
        area++;
        const x = i % w, y = (i - x) / w;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (mask[j] && !label[j]) { label[j] = next; stack[sp++] = j; }
          }
        }
      }
      const ch = y1 - y0 + 1, cw = x1 - x0 + 1;
      sizeOf.push(ch * 65536 + cw);
      // Letter-sized: a subtitle line is 8% to 60% of the strip's height,
      // and a letter (or a character's part) is at least a third of that.
      if (ch < Math.max(4, h * 0.05) || ch > h * 0.62 || cw > ch * 4 || area < ch * cw * 0.08) continue;
      comps.push({ x0, x1, y0, y1, ch, cw, cy: (y0 + y1) / 2, lab: next, area });
    }
    if (dbg) dbg.comps = comps;
    if (!comps.length) return null;
    comps.sort((a, b) => a.x0 - b.x0);
    const lim = comps.length > 600 ? comps.slice().sort((a, b) => b.ch - a.ch).slice(0, 600) : comps;
    // One chain per seed: the band is the seed's height, members overlap it
    // by half their own height and are no more than 1.8 band heights apart.
    function chainFrom(seed) {
      const H = seed.ch, top = seed.y0, bot = seed.y1;
      const on = lim.filter((c) => {
        const ov = Math.min(bot, c.y1) - Math.max(top, c.y0) + 1;
        return ov >= c.ch * 0.5 && c.ch <= H * 1.15 && c.ch >= H * 0.12;
      }).sort((a, b) => a.x0 - b.x0);
      const k = on.indexOf(seed);
      let lo = k, hi = k, left = seed.x0, right = seed.x1;
      // 1.8 heights: a flat character (一, 二) is too thin to count as a
      // shape and leaves a gap of its own width plus the spacing.
      while (lo > 0 && left - on[lo - 1].x1 <= H * 1.8) { lo--; left = Math.min(left, on[lo].x0); }
      while (hi < on.length - 1 && on[hi + 1].x0 - right <= H * 1.8) { hi++; right = Math.max(right, on[hi].x1); }
      const members = on.slice(lo, hi + 1);
      let tall = 0, ink = 0;
      const aspects = [];
      for (const c of members) { if (c.ch >= H * 0.55) tall++; ink += c.area; aspects.push(c.cw / c.ch); }
      const width = right - left + 1;
      // How much of the band is letters: scenery chains are sparse.
      const fill = ink / (width * H);
      // Rows of thin upright bars (railings, the ribs of a lantern, a
      // curtain's folds) chain as well as letters do. Letters are seldom
      // that thin, most of them at least.
      aspects.sort((a, b) => a - b);
      const bars = aspects[aspects.length >> 1] < 0.25 ? 0.3 : 1;
      const score = (width / H) * Math.min(1, fill / 0.18) * Math.min(1, tall / 2) * bars;
      return { members, left, right, top, bot, H, score, tall };
    }
    let best = null;
    // A subtitle line is at least about 3% of the picture's height, which
    // is an eighth of a strip a quarter of the picture high.
    const seeds = lim.filter((c) => c.ch >= h * 0.12).sort((a, b) => b.ch - a.ch).slice(0, 80);
    for (const sd of seeds) {
      const c = chainFrom(sd);
      if (c.tall < 1 || c.right - c.left + 1 < c.H * 1.2) continue;
      if (!best || c.score > best.score) best = c;
    }
    if (!best || best.score < 1.2) return null;
    // A second line right above or below, about as tall, overlapping in x.
    let lines = [best];
    for (const sd of seeds) {
      if (best.members.indexOf(sd) >= 0) continue;
      const gap = sd.y0 > best.bot ? sd.y0 - best.bot : best.top - sd.y1;
      if (gap < 0 || gap > best.H * 0.9 || sd.ch < best.H * 0.6 || sd.ch > best.H * 1.5) continue;
      const c = chainFrom(sd);
      if (c.score < best.score * 0.35 || c.right < best.left || c.left > best.right) continue;
      lines = sd.y0 > best.bot ? [best, c] : [c, best];
      break;
    }
    const keep = new Uint8Array(n);
    const labs = new Set();
    let left = w, right = 0, top = h, bot = 0;
    for (const ln of lines) {
      for (const c of ln.members) labs.add(c.lab);
      left = Math.min(left, ln.left); right = Math.max(right, ln.right);
      top = Math.min(top, ln.top); bot = Math.max(bot, ln.bot);
    }
    const lineH = Math.round(lines.reduce((m, l) => m + l.H, 0) / lines.length);
    // Small pieces inside the box (dots, short strokes the size filter left
    // out) belong to the letters. Big ones are the scene showing through.
    for (let y = top; y <= bot; y++) {
      for (let x = left; x <= right; x++) {
        const i = y * w + x, lab = label[i];
        if (!lab) continue;
        const sz = sizeOf[lab];
        if (labs.has(lab) || ((sz >>> 16) <= lineH * 1.2 && (sz & 65535) <= lineH * 1.5)) keep[i] = 1;
      }
    }
    return { x: left, y: top, w: right - left + 1, h: bot - top + 1, lines: lines.length, lineH,
      score: lines.reduce((m, l) => m + l.score, 0), keep };
  }

  // A small fingerprint of the text pixels, to tell "same line still on
  // screen" from "a new line" without reading anything: the strip in a
  // 48 x 8 grid, each cell how much of it is text.
  const SIG_W = 48, SIG_H = 8;
  function signature(mask, w, h) {
    const sig = new Uint8Array(SIG_W * SIG_H);
    const cnt = new Uint32Array(SIG_W * SIG_H);
    const area = new Uint32Array(SIG_W * SIG_H);
    for (let y = 0; y < h; y++) {
      const gy = Math.min(SIG_H - 1, Math.floor(y * SIG_H / h));
      for (let x = 0; x < w; x++) {
        const gx = Math.min(SIG_W - 1, Math.floor(x * SIG_W / w));
        const k = gy * SIG_W + gx;
        area[k]++;
        cnt[k] += mask[y * w + x];
      }
    }
    for (let k = 0; k < sig.length; k++) sig[k] = area[k] ? Math.round(255 * cnt[k] / area[k]) : 0;
    return sig;
  }
  // 0 (same) .. 1 (nothing alike). Two empty strips are the same.
  function sigDiff(a, b) {
    if (!a || !b) return 1;
    let d = 0, s = 0;
    for (let k = 0; k < a.length; k++) { d += Math.abs(a[k] - b[k]); s += Math.max(a[k], b[k]); }
    return s ? d / s : 0;
  }

  // ---- the text: what is worth showing -----------------------------------------
  const CJK_RE = /[぀-ヿ㐀-鿿豈-﫿가-힯]/;
  const CJK_G = /[぀-ヿ㐀-鿿豈-﫿가-힯]/g;
  // Tesseract puts a space between every Chinese or Japanese character, and
  // often between a character and the punctuation after it.
  function tidy(text, lang) {
    let s = String(text || "").replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
    if (CJK_TESS.test(lang || "") || CJK_RE.test(s)) {
      for (let i = 0; i < 2; i++) {
        s = s.replace(/([　-ヿ㐀-鿿豈-﫿＀-￯])[ \t]+(?=[　-ヿ㐀-鿿豈-﫿＀-￯])/g, "$1");
      }
    }
    // A capital I alone is read as a bar: "Well, | don't".
    if (!CJK_TESS.test(lang || "")) s = s.replace(/(^|[\s"'(])\|(?=[\s'\u2019,.!?]|$)/gm, "$1I");
    // Edge noise the outline turns into: bars, tildes, stray quotes.
    s = s.split("\n").map((l) => l.replace(/^[\s|_~`'"\u2018\u2019\u201c\u201d^.,:;=\-\u3001\u3002\uff0c\uff1a\uff1b\u00bb\u00ab]+|[\s|_~`^=\-\u2018\u201c]+$/g, "").replace(/\s{2,}/g, " ")).filter(Boolean).join("\n");
    return s.trim();
  }
  // Is this a subtitle in the language being read, or noise? lines:
  // [{text, conf}] (conf 0..100, or null from the AI reader).
  function acceptLines(lines, lang) {
    const keep = [];
    for (const ln of lines || []) {
      const t = tidy(ln && ln.text, lang);
      if (!t) continue;
      if (ln.conf != null && ln.conf < 55) continue;
      const chars = t.replace(/\s+/g, "");
      if (chars.length < 2) continue;
      const letters = (chars.match(/\p{L}/gu) || []).length;
      if (letters / chars.length < 0.6) continue;           // mostly symbols: noise
      if (CJK_TESS.test(lang || "")) {
        const cjk = (chars.match(CJK_G) || []).length;
        if (cjk / letters < 0.5) continue;                   // Latin junk from a CJK model
      } else if (!/\p{L}{2,}/u.test(t)) continue;
      keep.push(t);
    }
    return keep.join("\n");
  }

  // ---- the running reader --------------------------------------------------------
  // opts: {
  //   getVideo(), area(), lang() (Tesseract model name), engine() ("local"|"ai"),
  //   send(msg) -> Promise<answer> (to the worker),
  //   onText(text)                 (the line on screen changed; "" = none),
  //   onState(state, info)         ("loading"|"ready"|"blocked"|"black"|"error"|"nolang")
  // }
  function create(opts) {
    let timer = 0, running = false, busy = false;
    let canvas = null, ctx = null;
    let lastSig = null;          // the previous look
    let readSig = null;          // the strip the current text came from
    let pendingSig = null;       // changed while a read was in flight
    let emptyLooks = 0;          // looks in a row with no text in the strip
    let changedSince = 0;        // when the strip first stopped matching the line read
    let mode = 0;                // which kind of lettering the last line was (textMask)
    const prevMasks = [null, null, null];   // each kind's mask in the previous look
    let blankedMidRead = false;  // the strip went blank while a read was out
    let lastBox = null;          // where the line on screen was read
    let lastConf = null;         // how sure the reader was of it
    let emptyReads = 0;          // readings in a row that found nothing
    let prevImg = null;          // the previous look's picture
    let againAt = 0;             // after an unreadable look: not before this
    let widenNext = false;       // …and then with more room at the ends
    let text = "";
    let blackSince = 0, readyLang = "", warmed = "", stateSent = "";
    let gen = 0;                 // stop() invalidates reads in flight
    let retryAt = 0;             // after a failure: wait before asking again

    function state(s, info) {
      if (stateSent === s) return;
      stateSent = s;
      try { opts.onState && opts.onState(s, info || {}); } catch (_e) { /* ignore */ }
    }
    function setText(t) {
      if (t === text) return;
      text = t;
      try { opts.onText && opts.onText(t); } catch (_e) { /* ignore */ }
    }
    function schedule(ms) {
      clearTimeout(timer);
      if (running) timer = setTimeout(tick, ms);
    }

    // The read area of the current frame, as pixels. null when there is
    // nothing to look at yet.
    function grab(v) {
      const vw = v.videoWidth, vh = v.videoHeight;
      if (!vw || !vh) return null;
      const a = cleanArea(opts.area && opts.area());
      const sx = Math.round(a.l * vw), sy = Math.round(a.t * vh);
      const sw = Math.max(8, Math.round((a.r - a.l) * vw)), sh = Math.max(8, Math.round((a.b - a.t) * vh));
      // Large frames are scaled down to 1280 px wide: plenty for text, and
      // the cleanup below stays a few milliseconds.
      const k = Math.min(1, 1280 / sw);
      const w = Math.max(8, Math.round(sw * k)), h = Math.max(8, Math.round(sh * k));
      if (!canvas) {
        canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(w, h) : document.createElement("canvas");
        ctx = canvas.getContext("2d", { willReadFrequently: true });
      }
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.drawImage(v, sx, sy, sw, sh, 0, 0, w, h);
      const img = ctx.getImageData(0, 0, w, h);     // throws on a cross-origin picture
      return { img, w, h };
    }

    function meanConf(lines) {
      const c = (lines || []).map((l) => l && l.conf).filter((x) => typeof x === "number");
      return c.length ? c.reduce((a, b) => a + b, 0) / c.length : null;
    }
    // Two readings of one line: most characters in common.
    function alike(a, b) {
      const A = [...a.replace(/\s+/g, "")], B = [...b.replace(/\s+/g, "")];
      if (!A.length || !B.length) return false;
      const pool = B.slice();
      let common = 0;
      for (const ch of A) { const k = pool.indexOf(ch); if (k >= 0) { common++; pool.splice(k, 1); } }
      return common / Math.max(A.length, B.length) >= 0.5;
    }
    // How much two boxes share, over the smaller one.
    function overlap(a, b) {
      const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ix <= 0 || iy <= 0) return 0;
      return (ix * iy) / Math.max(1, Math.min(a.w * a.h, b.w * b.h));
    }
    // The strip at half size (every other pixel) when it is wider than 700 px.
    function half(g) {
      if (g.w <= 700) return { data: g.img.data, w: g.w, h: g.h, f: 1 };
      const w = g.w >> 1, h = g.h >> 1, src = g.img.data, out = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const q = ((y * 2) * g.w + x * 2) * 4, o = (y * w + x) * 4;
          out[o] = src[q]; out[o + 1] = src[q + 1]; out[o + 2] = src[q + 2]; out[o + 3] = 255;
        }
      }
      return { data: out, w, h, f: 2 };
    }
    // The colour of the letters: the median of each channel over the pixels
    // of the chained shapes. Subtitle lettering is one colour; the scenery
    // around it is many.
    function inkColor(d, b) {
      const rs = [], gs = [], bs = [];
      for (let y = b.y; y < b.y + b.h; y++) {
        for (let x = b.x; x < b.x + b.w; x++) {
          const i = y * d.w + x;
          if (!b.keep[i]) continue;
          rs.push(d.data[i * 4]); gs.push(d.data[i * 4 + 1]); bs.push(d.data[i * 4 + 2]);
        }
      }
      if (!rs.length) return null;
      const med = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
      return [med(rs), med(gs), med(bs)];
    }

    // Shapes of the letters' colour that are no letters: a patch of the
    // scene (a white roof under white text) taller or wider than a character,
    // or reaching well above or below the line. Tesseract reads nothing at
    // all from a line with one of those stuck to it; without it, it reads
    // the rest. Specks of grain go too. In place, over the crop x0..x1, y0..y1 of a mask g.w wide.
    function dropBlobs(m, gw, x0, y0, x1, y1, box) {
      const H = box.lineH, top = box.y - H * 0.5, bot = box.y + box.h + H * 0.5;
      const seen = new Uint8Array(m.length), stack = [];
      const pix = [];
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i0 = y * gw + x;
          if (!m[i0] || seen[i0]) continue;
          let ax = x, bx = x, ay = y, by = y;
          pix.length = 0;
          stack.push(i0); seen[i0] = 1;
          while (stack.length) {
            const i = stack.pop();
            pix.push(i);
            const px = i % gw, py = (i - px) / gw;
            if (px < ax) ax = px; if (px > bx) bx = px;
            if (py < ay) ay = py; if (py > by) by = py;
            for (let dy = -1; dy <= 1; dy++) {
              const yy = py + dy;
              if (yy < y0 || yy >= y1) continue;
              for (let dx = -1; dx <= 1; dx++) {
                const xx = px + dx;
                if (xx < x0 || xx >= x1) continue;
                const j = yy * gw + xx;
                if (m[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
              }
            }
          }
          const hh = by - ay + 1, ww = bx - ax + 1;
          // …and specks: the scene's grain in the same colour (a dot of a
          // letter is bigger).
          if (hh > H * 1.5 || ww > H * 3 || ay < top || by > bot || (hh < H * 0.12 && ww < H * 0.12)) for (const i of pix) m[i] = 0;
        }
      }
    }

    // A clean black-on-white picture of just the text, for Tesseract, or the
    // strip itself (as JPEG) for an AI model, which reads colour better.
    async function toDataUrl(g, box, forAi, widen) {
      const pad = Math.round(Math.max(8, box.lineH * 0.35));
      // After a reading that came back empty: wider at the ends. A first or
      // last character that touched the scenery (one shape with it, too big
      // to be a letter) is left out of the chain, and the colour filter
      // below still finds its strokes. Not every time: over a busy picture
      // the extra width brings in more scenery than it rescues letters.
      const padX = forAi || !widen ? pad : Math.round(Math.max(8, box.lineH * 1.2));
      const x0 = Math.max(0, box.x - padX), y0 = Math.max(0, box.y - pad);
      const x1 = Math.min(g.w, box.x + box.w + padX), y1 = Math.min(g.h, box.y + box.h + pad);
      const cw = x1 - x0, ch = y1 - y0;
      // Tesseract reads best at a line height of about 30 to 45 px. Wider
      // than 2000 px only costs time: a long line keeps its height up to
      // there and is not blown up past it.
      const k = forAi ? 1 : Math.max(1, Math.min(3, 40 / Math.max(1, box.lineH), 2000 / Math.max(1, cw)));
      // A white margin around the text: a letter cut by the picture's edge
      // reads as a different one, and Tesseract wants some room anyway.
      const mg = forAi ? 0 : Math.round(Math.max(10, box.lineH * k * 0.4));
      const ow = Math.round(cw * k) + 2 * mg, oh = Math.round(ch * k) + 2 * mg;
      const out = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(ow, oh) : Object.assign(document.createElement("canvas"), { width: ow, height: oh });
      const octx = out.getContext("2d");
      if (forAi) {
        octx.putImageData(g.img, -x0, -y0, x0, y0, cw, ch);
      } else {
        const src = new ImageData(cw, ch);
        const d = src.data, px = g.img.data, ink = box.color || [255, 255, 255], pv = g.prev;
        // Pixels of the letters' own colour, inside the box: the shapes of
        // the scene that came through the mask are other colours.
        const m = new Uint8Array(g.w * g.h);
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const q = (y * g.w + x) * 4;
            if (Math.abs(px[q] - ink[0]) > 60 || Math.abs(px[q + 1] - ink[1]) > 60 || Math.abs(px[q + 2] - ink[2]) > 60) continue;
            // Grain of the same colour in a moving scene was elsewhere a
            // moment ago; the letters were right here.
            if (pv && (Math.abs(pv[q] - ink[0]) > 60 || Math.abs(pv[q + 1] - ink[1]) > 60 || Math.abs(pv[q + 2] - ink[2]) > 60)) continue;
            m[y * g.w + x] = 1;
          }
        }
        dropBlobs(m, g.w, x0, y0, x1, y1, box);
        for (let y = 0; y < ch; y++) {
          for (let x = 0; x < cw; x++) {
            // The mask grown by one pixel: Tesseract reads thin strokes
            // better a little bolder.
            const gx = x + x0, gy = y + y0;
            let on = 0;
            for (let dy = -1; dy <= 1 && !on; dy++) {
              const yy = gy + dy;
              if (yy < 0 || yy >= g.h) continue;
              for (let dx = -1; dx <= 1; dx++) {
                const xx = gx + dx;
                if (xx >= 0 && xx < g.w && m[yy * g.w + xx]) { on = 1; break; }
              }
            }
            const p = (y * cw + x) * 4;
            const v = on ? 0 : 255;
            d[p] = d[p + 1] = d[p + 2] = v; d[p + 3] = 255;
          }
        }
        const tmp = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(cw, ch) : Object.assign(document.createElement("canvas"), { width: cw, height: ch });
        tmp.getContext("2d").putImageData(src, 0, 0);
        octx.imageSmoothingEnabled = true;
        octx.fillStyle = "#fff";
        octx.fillRect(0, 0, ow, oh);
        octx.drawImage(tmp, mg, mg, ow - 2 * mg, oh - 2 * mg);
      }
      const type = forAi ? "image/jpeg" : "image/png";
      if (out.convertToBlob) {
        const blob = await out.convertToBlob({ type, quality: 0.85 });
        return await new Promise((res, rej) => {
          const fr = new FileReader();
          fr.onload = () => res(fr.result);
          fr.onerror = () => rej(fr.error);
          fr.readAsDataURL(blob);
        });
      }
      return out.toDataURL(type, 0.85);
    }

    async function warm(lang) {
      if (warmed === lang) return true;
      state("loading", { lang });
      const r = await opts.send({ type: "ocrPrepare", lang }).catch(() => null);
      if (!running) return false;
      if (!r || !r.ok) {
        retryAt = Date.now() + 20000;
        state("error", { code: (r && r.code) || "model", lang });
        return false;
      }
      warmed = lang;
      state("ready", { lang });
      return true;
    }

    async function read(g, box, sig) {
      busy = true;
      const my = gen;
      const ai = opts.engine && opts.engine() === "ai";
      const lang = (opts.lang && opts.lang()) || "";
      try {
        if (!ai && !lang) { state("nolang"); return; }
        if (!ai && !(await warm(lang))) return;
        if (my !== gen) return;
        const image = await toDataUrl(g, box, ai, widenNext);
        widenNext = false;
        const r = await opts.send({ type: "ocr", engine: ai ? "ai" : "local", lang, image,
          psm: box.lines === 1 ? "7" : "6" }).catch(() => null);
        if (my !== gen || !running) return;
        if (!r || !r.ok) {
          retryAt = Date.now() + 20000;
          state("error", { code: (r && r.code) || "ocr", lang });
          return;
        }
        if (stateSent === "error") state("ready", { lang });
        // The line left the picture while this read was out: painting it now
        // would put a subtitle on screen that the video no longer shows.
        if (blankedMidRead) { blankedMidRead = false; return; }
        readSig = sig;
        const lines = r.lines || [{ text: r.text || "", conf: null }];
        const got = acceptLines(lines, ai ? "" : lang);
        const conf = meanConf(lines);
        // A second reading of the line already shown (same place, the scene
        // moving behind it) replaces it only when it is a better reading.
        // A poor one is not a reason to blank the line or garble it: the line
        // on screen leaving is what clears it, two empty looks in a row.
        // A new line in the same place (most subtitles are) is not a second
        // reading: its shapes differ. Keeping the old text for it was how the
        // previous line stayed on screen while the next one was up.
        // Nothing readable: try the same strip again shortly, a frame later,
        // rather than waiting for it to change (which a line that is still
        // up never does). The text on screen stays for one such try: it may
        // be the same line with the scene moving behind it. A second empty
        // reading means it is not: a new line in the same place (most
        // subtitles are) that does not read yet, and keeping the old text
        // for it was how the previous line stayed up while the next one was.
        if (!got) {
          readSig = null; againAt = Date.now() + 250; widenNext = true;
          if (text && ++emptyReads < 2) return;
        } else emptyReads = 0;
        // A second reading of the line already shown replaces it only when
        // it is a better one.
        if (got && text && got !== text && lastBox && overlap(box, lastBox) > 0.6 && alike(got, text) &&
          conf != null && lastConf != null && conf <= lastConf + 3) return;
        lastBox = box;
        lastConf = conf;
        setText(got);
      } finally {
        if (my === gen) busy = false;
      }
    }

    function tick() {
      timer = 0;
      if (!running) return;
      const v = opts.getVideo && opts.getVideo();
      if (!v || v.readyState < 2 || document.hidden) { schedule(600); return; }
      if (Date.now() < retryAt) { schedule(1000); return; }
      let g;
      try { g = grab(v); } catch (_e) { state("blocked"); stop(); return; }
      if (!g) { schedule(500); return; }
      // Every kind of lettering is looked for, and the one whose shapes line
      // up best as a subtitle line wins. Over a moving picture, a pixel only
      // counts when it was text in the previous look too: the letters hold
      // still and the scenery behind them does not.
      // Looked for at half size when the strip is wide: three kinds of
      // lettering per look at full size kept a core busy.
      // The previous look's picture, when it is a moment ago and the video
      // plays: the letters hold still between the two, the scene does not.
      g.prev = prevImg && !v.paused && Date.now() - prevImg.at < 400 && prevImg.w === g.w && prevImg.h === g.h ? prevImg.data : null;
      prevImg = { data: g.img.data, w: g.w, h: g.h, at: Date.now() };
      const d = half(g);
      let found = null;
      for (let md = 0; md < MASK_MODES; md++) {
        const tm = textMask(d.data, d.w, d.h, md);
        const prev = prevMasks[md];
        prevMasks[md] = tm.mask;
        let m = tm.mask;
        if (prev && prev.length === m.length && !v.paused) {
          m = new Uint8Array(m.length);
          for (let i = 0; i < m.length; i++) m[i] = tm.mask[i] & prev[i];
        }
        const bx = tm.count ? findText(m, d.w, d.h) : null;
        // White or yellow first: a white line with a thick black border also
        // looks like dark letters with a light edge (mode 2), and read that
        // way it is hollow. Dark lettering is the rare one. A small bonus
        // for the kind that found the last line: ties go to it.
        const sc = bx ? bx.score * MODE_WEIGHT[md] * (md === mode ? 1.15 : 1) : 0;
        if (!found || sc > found.sc) found = { mask: tm.mask, count: tm.count, box: bx, md, sc };
      }
      const { count } = found;
      g.mode = found.md;
      if (opts.onLook) { try { opts.onLook({ md: found.md, sc: +found.sc.toFixed(2), box: found.box && { x: found.box.x, y: found.box.y, w: found.box.w, h: found.box.h, lines: found.box.lines } }); } catch (_e) { /* test hook */ } }
      // A protected (DRM) picture is drawn as pure black, every frame.
      if (!v.paused) {
        let lit = false;
        const d = g.img.data;
        for (let p = 0; p < d.length; p += 64) if (d[p] | d[p + 1] | d[p + 2]) { lit = true; break; }
        if (lit) blackSince = 0;
        else if (!blackSince) blackSince = Date.now();
        else if (Date.now() - blackSince > 8000) { state("black"); stop(); return; }
      }
      const small = count ? found.box : null;
      if (small) mode = found.md;
      // The fingerprint of the line's own shapes, not of the strip: the
      // scenery behind it no longer reads as "the line changed".
      const sig = small ? signature(small.keep, d.w, d.h) : null;
      const f = d.f;
      const box = small && { x: small.x * f, y: small.y * f, w: small.w * f, h: small.h * f,
        lines: small.lines, lineH: small.lineH * f, color: inkColor(d, small) };
      if (!box) {
        // The line went away: clear on the second empty look in a row. One
        // bright frame (a beach, a white wall behind the text) used to blank
        // the line, cancel its translation on the page and force a fresh read
        // of the same subtitle a moment later.
        if (++emptyLooks >= 2) {
          lastSig = null; readSig = null; pendingSig = null; changedSince = 0; lastBox = null;
          if (busy) blankedMidRead = true;
          setText("");
        }
        schedule(v.paused ? 700 : (emptyLooks >= 2 ? 200 : 120));
        return;
      }
      emptyLooks = 0;
      if (!busy) blankedMidRead = false;
      const stable = sigDiff(sig, lastSig) < 0.08;
      lastSig = sig;
      if (readSig && sigDiff(sig, readSig) < 0.12) { changedSince = 0; schedule(v.paused ? 700 : 200); return; }   // same line
      // A new line is read once the strip holds still for one look. Over a
      // moving picture (a drone shot, a pan, an animated scene) the text
      // pixels never hold still, because the scene behind them leaks into
      // the mask: the reader used to wait for a stillness that never came and
      // kept showing the previous line. After 300 ms it reads anyway.
      if (!changedSince) changedSince = Date.now();
      const overdue = Date.now() - changedSince > 300;
      if ((stable || overdue) && !busy && Date.now() >= againAt) {
        changedSince = 0;
        read(g, box, sig).finally(() => schedule(60));
      } else schedule(v.paused ? 400 : 100);
    }

    function start() {
      if (running) return;
      running = true;
      gen++;
      busy = false;
      lastSig = readSig = pendingSig = null;
      changedSince = 0;
      blackSince = 0;
      retryAt = 0;
      stateSent = "";
      schedule(50);
    }
    function stop() {
      running = false;
      gen++;
      busy = false;
      clearTimeout(timer); timer = 0;
      lastSig = readSig = pendingSig = null;
      if (text) setText("");
    }
    return {
      start, stop,
      get running() { return running; },
      text: () => text,
      // Re-read now (the area or the language changed).
      reset: () => { readSig = null; lastSig = null; warmed = warmed && opts.lang && opts.lang() === warmed ? warmed : ""; },
    };
  }

  const api = Object.freeze({
    DEFAULT_AREA, MASK_MODES, cleanArea, tessLang, langOfTess, textMask, textBox, findText, signature, sigDiff, tidy, acceptLines, create,
  });
  try {
    Object.defineProperty(globalThis, "DS_OCR", { value: api, writable: false, configurable: false });
  } catch (_e) { /* already defined */ }
})();
