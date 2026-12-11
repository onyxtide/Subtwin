// Renders og/og.html to public/og.png (1200x630), the image link previews show.
// Needs Playwright with Chromium, Inter installed as a system font, and Noto
// Sans SC from @fontsource/noto-sans-sc (npm i @fontsource/noto-sans-sc) so
// the Chinese line renders the same on every machine.
// Run from site/: node og/render.mjs
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(process.cwd(), "package.json"));
const { chromium } = createRequire(import.meta.url)("playwright");
let fontCss = "";
for (const w of [500, 700, 800]) {
  const file = require.resolve(`@fontsource/noto-sans-sc/files/noto-sans-sc-chinese-simplified-${w}-normal.woff2`);
  const b64 = readFileSync(file).toString("base64");
  fontCss += `@font-face{font-family:"Noto Sans SC";font-weight:${w};src:url(data:font/woff2;base64,${b64}) format("woff2");}`;
}
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.goto("file://" + path.join(here, "og.html"));
await page.addStyleTag({ content: fontCss });
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(here, "..", "public", "og.png") });
await browser.close();
console.log("wrote public/og.png");

// A 256-colour palette keeps the file near 70 KB instead of 300 KB: WhatsApp
// drops the large preview for images over about 300 KB.
import { execFileSync } from "node:child_process";
try {
  execFileSync("python3", ["-c",
    "import sys;from PIL import Image as I;p=sys.argv[1];" +
    "I.open(p).convert('RGB').quantize(colors=256,method=I.Quantize.MEDIANCUT,dither=I.Dither.FLOYDSTEINBERG).save(p,optimize=True)",
    path.join(here, "..", "public", "og.png")]);
  console.log("shrunk to a 256-colour palette");
} catch (e) { console.warn("could not shrink (needs python3 + Pillow):", e.message); }
