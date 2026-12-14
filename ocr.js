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
  function textMask(rgba, w, h) {
    const n = w * h;
    const bright = new Uint8Array(n);
    const ii = new Int32Array((w + 1) * (h + 1));      // integral image of "dark"
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4;
        const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
        const lum = (r * 299 + g * 587 + b * 114) / 1000;
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        if ((lum >= 185 && mx - mn <= 70) || (r >= 190 && g >= 165 && b <= 140)) bright[y * w + x] = 1;
        if (lum <= 85) row++;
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
    let blankedMidRead = false;  // the strip went blank while a read was out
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

    // A clean black-on-white picture of just the text, for Tesseract, or the
    // strip itself (as JPEG) for an AI model, which reads colour better.
    async function toDataUrl(g, box, forAi) {
      const pad = Math.round(Math.max(8, box.lineH * 0.35));
      const x0 = Math.max(0, box.x - pad), y0 = Math.max(0, box.y - pad);
      const x1 = Math.min(g.w, box.x + box.w + pad), y1 = Math.min(g.h, box.y + box.h + pad);
      const cw = x1 - x0, ch = y1 - y0;
      // Tesseract reads best at a line height of about 40 to 60 px.
      const k = forAi ? 1 : Math.max(1, Math.min(3, 48 / Math.max(1, box.lineH)));
      const ow = Math.round(cw * k), oh = Math.round(ch * k);
      const out = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(ow, oh) : Object.assign(document.createElement("canvas"), { width: ow, height: oh });
      const octx = out.getContext("2d");
      if (forAi) {
        octx.putImageData(g.img, -x0, -y0, x0, y0, cw, ch);
      } else {
        const src = new ImageData(cw, ch);
        const d = src.data, m = g.mask;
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
        octx.drawImage(tmp, 0, 0, ow, oh);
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
        const image = await toDataUrl(g, box, ai);
        const r = await opts.send({ type: "ocr", engine: ai ? "ai" : "local", lang, image }).catch(() => null);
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
        setText(acceptLines(r.lines || [{ text: r.text || "", conf: null }], ai ? "" : lang));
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
      const { mask, count } = textMask(g.img.data, g.w, g.h);
      g.mask = mask;
      // A protected (DRM) picture is drawn as pure black, every frame.
      if (!v.paused) {
        let lit = false;
        const d = g.img.data;
        for (let p = 0; p < d.length; p += 64) if (d[p] | d[p + 1] | d[p + 2]) { lit = true; break; }
        if (lit) blackSince = 0;
        else if (!blackSince) blackSince = Date.now();
        else if (Date.now() - blackSince > 8000) { state("black"); stop(); return; }
      }
      const box = count ? textBox(mask, g.w, g.h) : null;
      const sig = box ? signature(mask, g.w, g.h) : null;
      if (!box) {
        // The line went away: clear on the second empty look in a row. One
        // bright frame (a beach, a white wall behind the text) used to blank
        // the line, cancel its translation on the page and force a fresh read
        // of the same subtitle a moment later.
        if (++emptyLooks >= 2) {
          lastSig = null; readSig = null; pendingSig = null;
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
      if (readSig && sigDiff(sig, readSig) < 0.12) { schedule(v.paused ? 700 : 200); return; }   // same line
      if (stable && !busy) read(g, box, sig).finally(() => schedule(60));
      else schedule(v.paused ? 400 : 120);
    }

    function start() {
      if (running) return;
      running = true;
      gen++;
      busy = false;
      lastSig = readSig = pendingSig = null;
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
    DEFAULT_AREA, cleanArea, tessLang, langOfTess, textMask, textBox, signature, sigDiff, tidy, acceptLines, create,
  });
  try {
    Object.defineProperty(globalThis, "DS_OCR", { value: api, writable: false, configurable: false });
  } catch (_e) { /* already defined */ }
})();
