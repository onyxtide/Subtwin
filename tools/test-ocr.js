// tools/test-ocr.js: the picture reader's pure parts (ocr.js): language
// names, read area, which pixels count as subtitle text, change detection
// and the text filter. Run: node tools/test-ocr.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const ctx = { console };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, "ocr.js"), "utf8"), ctx);
const O = ctx.DS_OCR;

let fails = 0, checks = 0;
function eq(name, got, want) {
  checks++;
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { fails++; console.log("FAIL " + name + "\n  got  " + g + "\n  want " + w); }
}
function ok(name, cond) { eq(name, !!cond, true); }

// ---- languages
eq("zh-CN", O.tessLang("zh-CN"), "chi_sim");
eq("zh-Hant-TW", O.tessLang("zh-Hant-TW"), "chi_tra");
eq("zh_TW underscore", O.tessLang("zh_TW"), "chi_tra");
eq("es-419 falls back to es", O.tessLang("es-419"), "spa");
eq("unknown", O.tessLang("xx"), "");
eq("empty", O.tessLang(""), "");

// ---- read area
eq("no area: default", O.cleanArea(null), { t: 0.72, b: 0.98, l: 0.04, r: 0.96 });
eq("clamped", O.cleanArea({ t: -1, b: 2, l: 0.1, r: 0.9 }), { t: 0, b: 1, l: 0.1, r: 0.9 });
eq("too thin: default height", O.cleanArea({ t: 0.5, b: 0.52, l: 0, r: 1 }), { t: 0.72, b: 0.98, l: 0, r: 1 });
// A line counts by its size in the picture: the usual strip as before, a
// taller one (an upright video) lets a smaller part of it be a line.
eq("line size, usual strip", O.lineScale(O.cleanArea(null), false), 1);
eq("line size, thinner strip", O.lineScale({ t: 0.8, b: 0.95 }, false), 1);
eq("line size, upright video", +O.lineScale(O.UPRIGHT_AREA, true).toFixed(2), 0.65);
eq("line size, whole picture", O.lineScale({ t: 0, b: 1 }, true), 0.4);

// ---- pixels: a 400 x 60 strip on a mid-grey scene
function strip(w, h, paint) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = 120; px[i * 4 + 3] = 255; }
  const put = (x, y, r, g, b) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const p = (y * w + x) * 4; px[p] = r; px[p + 1] = g; px[p + 2] = b;
  };
  paint(put);
  return px;
}
// White "letters" (4 px strokes, 20 high) with a black outline, like real subtitles.
function letters(put, x0, y0, n, color) {
  const [r, g, b] = color || [255, 255, 255];
  for (let k = 0; k < n; k++) {
    const lx = x0 + k * 14;
    for (let y = y0 - 2; y < y0 + 22; y++) for (let x = lx - 2; x < lx + 6; x++) put(x, y, 0, 0, 0);
    for (let y = y0; y < y0 + 20; y++) for (let x = lx; x < lx + 4; x++) put(x, y, r, g, b);
  }
}
const W = 400, H = 60;
const subs = strip(W, H, (put) => letters(put, 100, 20, 10));
const m1 = O.textMask(subs, W, H);
ok("outlined white letters are text", m1.count >= 700);
const box = O.textBox(m1.mask, W, H);
ok("one text line found", box && box.lines === 1);
ok("box sits on the letters", box && box.x >= 98 && box.x <= 102 && box.y >= 18 && box.y <= 22);

const yellow = O.textMask(strip(W, H, (put) => letters(put, 100, 20, 6, [250, 220, 40])), W, H);
ok("yellow subtitles are text too", yellow.count >= 400);

// A bright sky with no dark edge anywhere near is not text.
const sky = O.textMask(strip(W, H, (put) => {
  for (let y = 0; y < 30; y++) for (let x = 0; x < W; x++) put(x, y, 235, 240, 245);
}), W, H);
eq("bright sky without an outline", sky.count, 0);

// A lit edge as tall as the strip, next to a dark area, is not a letter.
const pole = O.textMask(strip(W, H, (put) => {
  for (let y = 0; y < H; y++) { for (let x = 50; x < 56; x++) put(x, y, 0, 0, 0); for (let x = 56; x < 62; x++) put(x, y, 255, 255, 255); }
}), W, H);
eq("strip-tall bright edge dropped", pole.count, 0);
eq("no text line in an empty strip", O.textBox(pole.mask, W, H), null);

// ---- other kinds of lettering, and finding the line among scenery
const cyanStrip = strip(W, H, (put) => letters(put, 100, 20, 6, [40, 220, 240]));
ok("cyan lettering is not white text", O.textMask(cyanStrip, W, H, 0).count < 100);
ok("cyan lettering is coloured text", O.textMask(cyanStrip, W, H, 1).count >= 400);
const darkStrip = strip(W, H, (put) => {
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) put(x, y, 230, 230, 230);
  for (let k = 0; k < 6; k++) for (let y = 20; y < 40; y++) for (let x = 100 + k * 14; x < 104 + k * 14; x++) put(x, y, 20, 20, 20);
});
ok("dark lettering on a light scene", O.textMask(darkStrip, W, H, 2).count >= 400);
ok("three kinds of lettering", O.MASK_MODES === 3);

// A line off to one side, with scenery (tall bars, specks) across the strip.
function maskOf(paint) { const m = new Uint8Array(W * H); paint((x, y) => { if (x >= 0 && y >= 0 && x < W && y < H) m[y * W + x] = 1; }); return m; }
const scene = maskOf((on) => {
  for (let k = 0; k < 5; k++) for (let y = 38; y < 52; y++) for (let x = 12 + k * 13; x < 21 + k * 13; x++) if ((x + y) % 3) on(x, y);
  for (let x = 250; x < 390; x += 9) for (let y = 2; y < 58; y++) on(x, y);
  for (let k = 0; k < 40; k++) on((k * 97) % W, (k * 37) % H);
});
const found = O.findText(scene, W, H);
ok("line at the bottom left found", found && found.x <= 14 && found.x + found.w <= 80 && found.y >= 36 && found.y <= 40);
ok("one line", found && found.lines === 1);
eq("stripes alone are not a line", O.findText(maskOf((on) => { for (let x = 250; x < 390; x += 9) for (let y = 2; y < 58; y++) on(x, y); }), W, H), null);

// ---- change detection
const s1 = O.signature(m1.mask, W, H);
const again = O.signature(O.textMask(subs, W, H).mask, W, H);
const other = O.signature(O.textMask(strip(W, H, (put) => letters(put, 20, 20, 4)), W, H).mask, W, H);
eq("same line: no change", O.sigDiff(s1, again), 0);
ok("another line: a big change", O.sigDiff(s1, other) > 0.5);
const blank = O.signature(new Uint8Array(W * H), W, H);
eq("two empty strips are the same", O.sigDiff(blank, blank), 0);

// ---- text
eq("spaces between Chinese characters", O.tidy("你 好 ， 世 界", "chi_sim"), "你好，世界");
eq("leading comma and quote noise", O.tidy("， ”我们走吧", "chi_sim"), "我们走吧");
eq("bar read for I", O.tidy("Well, | don't know.", "eng"), "Well, I don't know.");
eq("bar kept in Chinese", O.tidy("| 你好", "chi_sim").includes("你好"), true);
eq("edge noise", O.tidy("~ Hello there _", "eng"), "Hello there");
eq("opening quote kept", O.tidy("\u201cDon't do that.\u201d", "eng"), "\u201cDon't do that.\u201d");
eq("guillemets kept", O.tidy("\u00abΜη το κάνεις αυτό\u00bb", "ell"), "\u00abΜη το κάνεις αυτό\u00bb");
eq("paired straight quote kept", O.tidy("\"Wait for me.\"", "eng"), "\"Wait for me.\"");
eq("lone straight quote dropped", O.tidy("' Wait for me.", "eng"), "Wait for me.");
eq("Chinese corner bracket kept", O.tidy("\u300c别这么做\u300d", "chi_sim"), "\u300c别这么做\u300d");

eq("low confidence dropped", O.acceptLines([{ text: "Hello there", conf: 40 }], "eng"), "");
eq("good line kept", O.acceptLines([{ text: "Hello there", conf: 88 }], "eng"), "Hello there");
eq("symbols are noise", O.acceptLines([{ text: "#@! %% ;;", conf: 90 }], "eng"), "");
eq("Latin junk from the Chinese model", O.acceptLines([{ text: "ll ii ww", conf: 90 }], "chi_sim"), "");
eq("two lines kept in order", O.acceptLines([{ text: "我 们 走 吧", conf: 90 }, { text: "快 点", conf: 80 }], "chi_sim"), "我们走吧\n快点");
eq("AI reader lines have no confidence", O.acceptLines([{ text: "Vamos ya", conf: null }], "spa"), "Vamos ya");

if (fails) { console.log(`ocr: ${fails} of ${checks} checks FAILED`); process.exit(1); }
console.log(`ocr: all ${checks} checks pass`);
