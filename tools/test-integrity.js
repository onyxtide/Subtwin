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


// ---- every language has its tables: font probe, writing system, preview
// line and font sample; and the ruler fonts carry every probe letter
const L = load("languages.js").YTDS_LANGS;
const F = load("fonts.js").YTDS_FONTS;
const localeDirs = new Set(fs.readdirSync(loc).map((d) => d.replace("_", "-")));
const LATIN_RE = /^[\u0000-\u02AF\u02BB\u0300-\u036F\u1E00-\u1EFF\s.,!?:;'"()\-]*$/;
const noProbe = [], noScript = [], noSample = [], noFontSample = [];
for (const l of L.all()) {
  const c = l.code;
  if (!F.PROBE[c]) { noProbe.push(c); continue; }
  if (!LATIN_RE.test(F.PROBE[c]) && !F.SCRIPT[c]) noScript.push(c);
  if (L.sample(c) === L.sample("en") && c !== "en") noSample.push(c);
  const hasLocale = localeDirs.has(c) || localeDirs.has(c.split("-")[0]) || c === "pt" || c === "iw";
  if (!hasLocale && !F.SAMPLE[c]) noFontSample.push(c);
}
eq("languages without a font probe", noProbe, []);
eq("non-Latin languages without a writing-system group", noScript, []);
eq("languages without a voice preview line", noSample, []);
eq("languages without a font sample", noFontSample, []);
const noOrder = Object.values(F.SCRIPT).filter((g, i, a) => a.indexOf(g) === i && !F.DEFAULT_ORDER[g]);
eq("writing systems without a default font order", noOrder, []);

function cmapOf(file) {
  const b = fs.readFileSync(file);
  const n = b.readUInt16BE(4);
  let cmap = -1;
  for (let i = 0; i < n; i++) if (b.toString("latin1", 12 + i * 16, 16 + i * 16) === "cmap") cmap = b.readUInt32BE(12 + i * 16 + 8);
  const set = new Set();
  const subs = b.readUInt16BE(cmap + 2);
  for (let i = 0; i < subs; i++) {
    const off = cmap + b.readUInt32BE(cmap + 4 + i * 8 + 4);
    const fmt = b.readUInt16BE(off);
    if (fmt === 4) {
      const segX2 = b.readUInt16BE(off + 6);
      const ends = off + 14, starts = ends + segX2 + 2;
      for (let s = 0; s < segX2 / 2; s++) {
        const e = b.readUInt16BE(ends + s * 2), st = b.readUInt16BE(starts + s * 2);
        if (st !== 0xFFFF) for (let cp = st; cp <= e; cp++) set.add(cp);
      }
    } else if (fmt === 12) {
      const groups = b.readUInt32BE(off + 12);
      for (let g = 0; g < groups; g++) {
        const st = b.readUInt32BE(off + 16 + g * 12), e = b.readUInt32BE(off + 20 + g * 12);
        for (let cp = st; cp <= e; cp++) set.add(cp);
      }
    }
  }
  return set;
}
for (const r of ["wide", "narrow"]) {
  const have = cmapOf(path.join(root, "fonts", "anchor-" + r + ".ttf"));
  const miss = new Set();
  for (const k in F.PROBE) for (const ch of F.PROBE[k]) if (!have.has(ch.codePointAt(0))) miss.add(k);
  eq("ruler " + r + " lacks letters of (run tools/build-anchor-fonts.py)", [...miss], []);
}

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

// ---- model lists: only models the extension can talk to (chat completions)
{
  const P = load("providers.js").YTDS_PROVIDERS;
  const ids = ["gpt-6-luna", "gpt-4o-transcribe", "gpt-4o-mini-tts", "whisper-1", "text-embedding-3-small",
    "dall-e-3", "o3-pro", "gpt-6.1-terra", "gpt-6.1-terra-pro", "gpt-realtime", "gpt-3.5-turbo-instruct", "davinci-002", "gpt-6-luna"];
  eq("usable models: chat ones, once", [...P.usableModels(ids)].sort(), ["gpt-6-luna", "gpt-6.1-terra"]);
  eq("not a chat model has its message", P.errorKey("notChat"), "byoErrNotChat");
  const groq = P.get("groq");
  eq("Groq suggests only free-tier models", !!groq && groq.models.every((m) => /gpt-oss/.test(m)), true);
  const mistral = P.get("mistral");
  eq("Mistral suggests nothing unverified", mistral && mistral.models.length, 0);
  const grokTts = P.tts.get("grok-tts");
  eq("Grok Voice origin", grokTts && grokTts.origin, "https://api.grok.com");
  eq("Grok Voice default", grokTts && grokTts.defaultVoice, "eve");
  eq("Grok Voice listVoices", grokTts && grokTts.listVoices, true);
  eq("Grok Voice built-in count", grokTts && grokTts.voices.length, 28);
  eq("Grok lang en", P.tts.grokLangFor("en"), "en");
  eq("Grok lang zh-CN", P.tts.grokLangFor("zh-CN"), "zh");
  eq("Grok lang zh-TW", P.tts.grokLangFor("zh-TW"), "zh");
  eq("Grok lang pt", P.tts.grokLangFor("pt"), "pt-BR");
  eq("Grok lang pt-PT", P.tts.grokLangFor("pt-PT"), "pt-PT");
  eq("Grok lang es", P.tts.grokLangFor("es"), "es-ES");
  eq("Grok lang es-MX", P.tts.grokLangFor("es-MX"), "es-MX");
  eq("Grok lang ar", P.tts.grokLangFor("ar"), "ar-SA");
  eq("Grok lang ar-EG", P.tts.grokLangFor("ar-EG"), "ar-EG");
  eq("Grok lang el unlisted", P.tts.grokLangFor("el"), "");
  eq("Grok lang nl unlisted", P.tts.grokLangFor("nl"), "");
  eq("Grok lang th unlisted", P.tts.grokLangFor("th"), "");
  eq("Grok owns eve", P.tts.voiceOwned(grokTts, "eve"), true);
  eq("Grok owns custom id", P.tts.voiceOwned(grokTts, "nlbqfwie"), true);
  eq("Grok rejects bad id", P.tts.voiceOwned(grokTts, "../bad"), false);
  eq("Grok label eve", P.tts.voiceLabel("eve"), "Eve");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  eq("manifest allows api.grok.com", manifest.optional_host_permissions.includes("https://api.grok.com/*"), true);
}

console.log(fails ? `${fails} of ${checks} checks failed` : `integrity: all ${checks} checks pass`);
process.exit(fails ? 1 : 0);
