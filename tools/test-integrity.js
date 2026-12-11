// tools/test-integrity.js: data and small-function checks from the v1.6
// audit (phase 3). Run: node tools/test-integrity.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const root = path.join(__dirname, "..");

let fails = 0, checks = 0;
function eq(name, got, want) {
  checks++;
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { fails++; console.log("FAIL " + name + "\n  got  " + g + "\n  want " + w); }
}

// ---- every locale has the same keys as English
const loc = path.join(root, "_locales");
const en = Object.keys(JSON.parse(fs.readFileSync(path.join(loc, "en/messages.json"), "utf8"))).sort();
for (const d of fs.readdirSync(loc)) {
  const keys = Object.keys(JSON.parse(fs.readFileSync(path.join(loc, d, "messages.json"), "utf8")));
  const missing = en.filter((k) => keys.indexOf(k) < 0);
  eq("locale " + d + " missing keys", missing.slice(0, 5), []);
}

// ---- the Chinese dictionary: every traditional pointer leads to entries
const sh = [];
for (let n = 0; n < 64; n++) sh.push(JSON.parse(fs.readFileSync(path.join(root, "vendor/zhdict", n + ".json"), "utf8")));
let dangling = 0;
for (const s of sh) {
  for (const [k, v] of Object.entries(s.w)) {
    if (typeof v !== "string") continue;
    if (!Array.isArray(sh[v.codePointAt(0) % 64].w[v])) dangling++;
  }
}
eq("zhdict dangling pointers", dangling, 0);

// ---- interface strings: substitutions
function load(file, extra) {
  const ctx = Object.assign({ console, chrome: { i18n: { getMessage: () => "" }, storage: { sync: { get() {} } } } }, extra || {});
  ctx.self = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), ctx);
  return ctx;
}
const i18nSrc = fs.readFileSync(path.join(root, "i18n-runtime.js"), "utf8");
const subst = vm.runInNewContext("(" + /function subst\(entry, subs\) \{[\s\S]*?\n  \}\n/.exec(i18nSrc)[0] + ")");
const entry = { message: "Saved $WORD$ for $$1", placeholders: { word: { content: "$1" } } };
eq("subst single string", subst(entry, "hola"), "Saved hola for $1");
eq("subst dollar in value", subst(entry, ["a$&b"]), "Saved a$&b for $1");

// ---- bug reports name the site and the video, nothing else
const D = load("diag.js", { URL }).YTDS_DIAG;
eq("diag youtube", D.diagPageRef("https://www.youtube.com/watch?v=abcdefghijk&t=3"), "youtube watch abcdefghijk");
eq("diag netflix", D.diagPageRef("https://www.netflix.com/watch/81234567?trackId=1"), "netflix watch 81234567");
eq("diag crunchyroll", D.diagPageRef("https://www.crunchyroll.com/watch/GY2P1Q98Y/the-title"), "crunchyroll watch GY2P1Q98Y");
eq("diag other path dropped", D.diagPageRef("https://www.youtube.com/@someone/videos"), "youtube (not a video page)");

// ---- the player's skin colours are the settings pages' own
{
  const css = fs.readFileSync(path.join(root, "skins.css"), "utf8");
  const cjs = fs.readFileSync(path.join(root, "content.js"), "utf8");
  const keys = JSON.parse(/const SKIN_KEYS = (\[[^\]]*\]);/.exec(cjs)[1]);
  const table = vm.runInNewContext("(" + /const PLAYER_SKINS = (\{[\s\S]*?\n  \});/.exec(cjs)[1] + ")");
  const re = /html\[data-skin="([a-z]+)"\] \{([^}]*)\}/g;
  let m, n = 0;
  while ((m = re.exec(css))) {
    n++;
    const toks = {};
    for (const t of m[2].matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) toks[t[1]] = t[2].trim();
    eq("player skin " + m[1], JSON.stringify(table[m[1]]), JSON.stringify(keys.map((k) => toks["--" + k])));
  }
  eq("player skins count", Object.keys(table).length, n);
}

console.log(fails ? `${fails} of ${checks} checks failed` : `integrity: all ${checks} checks pass`);
process.exit(fails ? 1 : 0);
