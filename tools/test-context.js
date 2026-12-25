// tools/test-context.js: the rolling context the own-key engines get (the
// sentences just before the lines being translated, with their translations).
// content.js picks the lines, background.js cleans them and puts them in the
// prompt. Run: node tools/test-context.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
function grab(src, name) {
  const i = src.indexOf("function " + name + "(");
  if (i < 0) throw new Error("missing " + name);
  let d = 0;
  for (let k = src.indexOf("{", i); k < src.length; k++) {
    if (src[k] === "{") d++;
    else if (src[k] === "}" && --d === 0) return src.slice(i, k + 1);
  }
  throw new Error("unbalanced " + name);
}
function grabConst(src, name) {
  const m = new RegExp("const " + name + " = [^\\n]*;").exec(src);
  if (!m) throw new Error("missing const " + name);
  return m[0];
}

let fails = 0, checks = 0;
function eq(name, got, want) {
  checks++;
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { fails++; console.log("FAIL " + name + "\n  got  " + g + "\n  want " + w); }
}
function ok(name, cond) { eq(name, !!cond, true); }

// ---- background.js: cleaning and the prompt
const bg = fs.readFileSync(path.join(root, "background.js"), "utf8");
const b = { console };
vm.createContext(b);
vm.runInContext([
  grabConst(bg, "CTX_MAX_LINES"),
  grabConst(bg, "NO_DASH_RULE"),
  'const SOURCE_RULES = "";',
  "const SUM_SCRIPTS = { el: /[\\u0370-\\u03FF]/ };",
  'const LANG_NAMES = { el: "Greek", es: "Spanish" };',
  ...["cleanContext", "batchContext", "contextBlock", "targetRule", "lineHolds", "contextText", "tailContext",
      "packNumbered", "packGrouped", "llmMessages", "alignedMessages", "exportMessages"].map((n) => grab(bg, n)),
  "this.api = { cleanContext, batchContext, contextBlock, contextText, tailContext, llmMessages, alignedMessages, exportMessages };"
].join("\n"), b);
const B = b.api;

eq("clean: not an array", B.cleanContext("x"), []);
eq("clean: drops empties, squeezes space",
  B.cleanContext([{ s: " " }, { s: "c\n d", t: " C " }, { s: "e" }]),
  [{ s: "c d", t: "C" }, { s: "e" }]);
eq("clean: last three of four", B.cleanContext([{ s: "1" }, { s: "2" }, { s: "3" }, { s: "4" }]).map((c) => c.s), ["2", "3", "4"]);
eq("clean: long line capped", B.cleanContext([{ s: "x".repeat(500) }])[0].s.length, 240);
eq("clean: junk entries", B.cleanContext([null, 5, { t: "only t" }, { s: "ok", t: null }]), [{ s: "ok" }]);

eq("batch: head's context, minus lines in the batch",
  B.batchContext([{ text: "B", ctx: [{ s: "A" }, { s: "B" }] }, { text: "C" }]), [{ s: "A" }]);
eq("batch: no context", B.batchContext([{ text: "B" }]), []);

eq("contextBlock: empty", B.contextBlock([], "Greek"), "");
const blk = B.contextBlock([{ s: "Did you see her?", t: "Την είδες;" }, { s: "No." }], "Greek");
ok("contextBlock: source line", blk.includes("Earlier: Did you see her?"));
ok("contextBlock: its translation", blk.includes("In Greek: Την είδες;"));
ok("contextBlock: untranslated line has no translation row", !/Earlier: No\.\nIn Greek/.test(blk));
ok("contextBlock: says not to translate it", /Never translate, repeat or number them/.test(blk));
eq("contextText (DeepL)", B.contextText([{ s: "a", t: "x" }, { s: "b" }]), "a b");
eq("tailContext: last three sentences with their rows",
  B.tailContext([["a1", "a2"], ["b"], ["c"], ["d1", "d2"]], [["A1", "A2"], ["B"], [""], ["D1", "D2"]]),
  [{ s: "b", t: "B" }, { s: "c" }, { s: "d1 d2", t: "D1 D2" }]);

const ctx = [{ s: "Where is Maria?", t: "Πού είναι η Μαρία;" }];
const plain = B.llmMessages(["She left."], "el", ctx);
ok("llm: context in the system prompt", plain[0].content.includes("Earlier: Where is Maria?"));
eq("llm: user message is only the numbered lines", plain[1].content, "1|She left.");
ok("llm: no context, no block", !B.llmMessages(["x"], "el")[0].content.includes("Earlier:"));
const al = B.alignedMessages(["She", "left."], "el", ctx);
ok("aligned: context in the system prompt", al[0].content.includes("In Greek: Πού είναι η Μαρία;"));
eq("aligned: user message", al[1].content, "1|She\n2|left.");
const ex = B.exportMessages([["She left."]], "el", ctx);
ok("export: context in the system prompt", ex[0].content.includes("Earlier: Where is Maria?"));
eq("export: user message", ex[1].content, "1.1|She left.");
ok("no em dash in the block", !blk.includes(String.fromCharCode(0x2014)));

// ---- content.js: which lines ride along
const content = fs.readFileSync(path.join(root, "content.js"), "utf8");
const c = { console };
vm.createContext(c);
vm.runInContext([
  grabConst(content, "CTX_LINES"),
  grabConst(content, "NOSPACE_CH"),
  "let settings = { engine: 'byo', targetLang: 'el' }, sentGroups = null, cueList = null, cueVideoId = 'v';",
  "const transCache = new Map(), nativeCache = new Map();",
  "let displaySpans = null, cueToDisplaySpan = null;",
  ...["groupKey", "joinGap", "joinParts", "groupTrans", "groupContext", "displaySpanAt",
      "nativeKey", "nativeContextBefore"].map((n) => grab(content, n)),
  "this.api = { groupContext, nativeContextBefore, set: (k, v) => { eval(k + ' = v'); }, transCache, nativeCache };"
].join("\n"), c);
const C = c.api;
C.set("sentGroups", [
  { startIdx: 0, endIdx: 0, text: "Hi Anna.", start: 0, end: 1000 },
  { startIdx: 1, endIdx: 2, text: "Are you coming tonight?", start: 1200, end: 3000 },
  { startIdx: 3, endIdx: 3, text: "Maybe.", start: 3500, end: 4000 },
  { startIdx: 4, endIdx: 4, text: "Long pause later.", start: 40000, end: 41000 },
  { startIdx: 5, endIdx: 5, text: "Then this.", start: 41500, end: 42000 }
]);
C.transCache.set("v g0", "Γεια σου Άννα.");
C.transCache.set("v 1", "Έρχεσαι");                // aligned: one line per cue
C.transCache.set("v 2", "απόψε;");
eq("group: up to three before, oldest first, translations joined",
  C.groupContext(2),
  [{ s: "Hi Anna.", t: "Γεια σου Άννα." }, { s: "Are you coming tonight?", t: "Έρχεσαι απόψε;" }]);
eq("group: first sentence has none", C.groupContext(0), undefined);
eq("group: a long silence starts a new scene", C.groupContext(3), undefined);
eq("group: after the silence, only what follows it",
  C.groupContext(4), [{ s: "Long pause later." }]);
C.set("settings", { engine: "gtx", targetLang: "el" });
eq("group: free engine sends none", C.groupContext(2), undefined);
C.set("settings", { engine: "byo", targetLang: "el" });

C.set("cueList", [
  { start: 0, dur: 900, text: "Hola." },
  { start: 1000, dur: 900, text: "¿Qué tal?" },
  { start: 2000, dur: 900, text: "¿Qué tal?" },
  { start: 3000, dur: 900, text: "Bien." }
]);
C.nativeCache.set("el|Hola.", "Γεια.");
eq("native: earlier distinct lines with what is in hand",
  C.nativeContextBefore(3), [{ s: "Hola.", t: "Γεια." }, { s: "¿Qué tal?" }]);
eq("native: first line", C.nativeContextBefore(0), undefined);

// ---- content.js: a span of nothing but hesitations
const f = { console };
vm.createContext(f);
vm.runInContext([
  grabConst(content, "FILLER_RE"),
  "let cueTrackKind = 'asr', cueList = [{ text: 'so' }, { text: 'mm.' }, { text: 'uh' }, { text: 'right' }];",
  grab(content, "asrFiller"), grab(content, "fillerSpan"),
  "this.api = { fillerSpan };"
].join("\n"), f);
eq("filler span: only hesitations", f.api.fillerSpan({ startIdx: 1, endIdx: 2 }), true);
eq("filler span: with words", f.api.fillerSpan({ startIdx: 0, endIdx: 1 }), false);

// ---- background.js: the direct lane waits on pacing, refuses on backoff
(async () => {
  const l = { console, Date, setTimeout };
  vm.createContext(l);
  vm.runInContext([
    "const hydrated = Promise.resolve();",
    "const sleep = (ms) => new Promise((r) => setTimeout(r, ms));",
    "function tag(e, o) { return Object.assign(e, o); }",
    "function laneBackoff() {}",
    "async " + grab(bg, "laneDirect"),
    "this.api = { laneDirect };"
  ].join("\n"), l);
  const lane = { id: "byo", gateUntil: Date.now() + 200, backoffMs: 0, minIntervalMs: 250, era: 0 };
  const t0 = Date.now();
  const got = await l.api.laneDirect(lane, async () => "ok").catch((e) => e.code);
  eq("lane: pacing gate is waited out", got, "ok");
  ok("lane: and it did wait", Date.now() - t0 >= 150);
  lane.gateUntil = Date.now() + 5000; lane.backoffMs = 3000;
  eq("lane: a real backoff refuses", await l.api.laneDirect(lane, async () => "ok").catch((e) => e.code), "limited");
  done();
})();
function done() {
console.log(fails ? "context: " + fails + " of " + checks + " checks FAILED" : "context: all " + checks + " checks pass");
process.exit(fails ? 1 : 0);
}
