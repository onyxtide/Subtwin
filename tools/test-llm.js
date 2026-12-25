// tools/test-llm.js: what the own-key engines are asked, and what is done with
// their answers. How much each provider's models think, what happens when a
// server refuses that field, the wrong-language check with its one retry, and
// the second slot of the lane for subtitles that need both languages.
// Run: node tools/test-llm.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const bg = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
function grab(name) {
  const i = bg.indexOf("function " + name + "(");
  if (i < 0) throw new Error("missing " + name);
  let d = 0;
  for (let k = bg.indexOf("{", bg.indexOf(")", i)); k < bg.length; k++) {
    if (bg[k] === "{") d++;
    else if (bg[k] === "}" && --d === 0) return (bg.slice(i - 6, i) === "async " ? "async " : "") + bg.slice(i, k + 1);
  }
  throw new Error("unbalanced " + name);
}
const between = (a, b) => {
  const i = bg.indexOf(a), j = bg.indexOf(b, i);
  if (i < 0 || j < 0) throw new Error("missing " + a);
  return bg.slice(i, j);
};
let fails = 0, checks = 0;
function eq(name, got, want) {
  checks++;
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { fails++; console.log("FAIL " + name + "\n  got  " + g + "\n  want " + w); }
}

const c = { console, URL, Date, setTimeout, calls: [], replies: [] };
vm.createContext(c);
vm.runInContext([
  "const NO_DASH_RULE = '', SOURCE_RULES = '', LANG_NAMES = { el: 'Greek', 'zh-CN': 'Simplified Chinese', es: 'Spanish' };",
  between("const SUM_SCRIPTS = {", "function sumLangHolds"),
  "const sleep = () => Promise.resolve();",
  "function tag(e, o) { return Object.assign(e, o); }",
  "function tailContext() { return []; }",
  ...["packNumbered", "contextBlock", "targetRule", "lineHolds", "llmMessages", "alignedMessages",
    "openAiEffort", "thinkingFor", "chatBody", "chatFixFor"].map(grab),
  "async function llmOnce(texts, tl, target, opts) { calls.push({ texts, tl, strict: !!(opts && opts.strict), ctx: !!(opts && opts.ctx) });" +
  " const r = replies.shift(); if (r && r.message) throw r; return r; }",
  grab("holdToTarget"), grab("llmTranslate"), grab("llmAligned"),
  "this.api = { thinkingFor, chatBody, chatFixFor, lineHolds, llmMessages, llmTranslate, llmAligned };"
].join("\n"), c);
const A = c.api;

// ---- how much each model thinks
const G = "https://generativelanguage.googleapis.com/v1beta/openai";
const body = (endpoint, model, fix) => {
  const b = A.chatBody({ endpoint, model, provider: {} }, [], fix);
  return [b.reasoning_effort || (b.reasoning && "or:" + b.reasoning.effort) || "", b.thinking ? b.thinking.type : ""].join("|");
};
for (const [endpoint, model, want] of [
  ["https://api.openai.com/v1", "gpt-6-luna", "none|"],
  ["https://api.openai.com/v1", "gpt-5-mini", "minimal|"],
  ["https://api.openai.com/v1", "gpt-4o-mini", "|"],
  [G, "gemini-3.1-flash-lite", "minimal|"], [G, "models/gemini-3.5-flash-lite", "minimal|"],
  [G, "gemini-3-flash-preview", "minimal|"], [G, "gemini-3.6-flash", "minimal|"],
  [G, "gemini-3.8-flash", "low|"], [G, "gemini-4-carbon", "low|"], [G, "gemini-3.1-pro-preview", "low|"],
  [G, "gemini-2.5-flash", "none|"], [G, "gemini-2.5-pro", "low|"], [G, "gemini-2.0-flash", "|"], [G, "gemma-4", "|"],
  ["https://api.x.ai/v1", "grok-4.3", "none|"], ["https://api.x.ai/v1", "grok-4.7", "low|"],
  ["https://api.x.ai/v1", "grok-4-fast-non-reasoning", "|"], ["https://api.x.ai/v1", "grok-3-mini", "|"],
  ["https://api.deepseek.com/v1", "deepseek-flash", "|disabled"],
  ["https://api.moonshot.ai/v1", "kimi-k3", "low|"], ["https://api.moonshot.cn/v1", "kimi-k2.6", "|disabled"],
  ["https://api.moonshot.ai/v1", "kimi-k2.7-code", "|"],
  ["https://api.z.ai/api/paas/v4", "glm-5.3-flash", "low|"], ["https://open.bigmodel.cn/api/paas/v4", "glm-5.1", "|disabled"],
  ["https://open.bigmodel.cn/api/paas/v4", "glm-4-flash", "|"],
  ["https://openrouter.ai/api/v1", "x/y", "or:none|"], ["https://openrouter.ai/api/v1", "openai/gpt-oss-20b", "or:low|"],
  ["https://api.groq.com/openai/v1", "openai/gpt-oss-20b", "low|"],
  ["https://api.mistral.ai/v1", "mistral-small", "|"], ["http://localhost:11434/v1", "qwen3", "|"]
]) eq("thinking: " + model, body(endpoint, model), want);

// ---- a refusal by name steps up to what the server takes
const step = (t, msg, fix) => A.chatFixFor(msg, A.chatBody(t, [], fix), fix);
const gem = { endpoint: G, model: "gemini-3.5-flash", provider: {} };
eq("refused: minimal, then low", step(gem, "Thinking level MINIMAL is not supported for this model", {}), { effort: "low" });
eq("refused: low, then nothing", step(gem, "reasoning_effort is not supported", { effort: "low" }), { effort: "" });
eq("refused: nothing left to drop", step(gem, "thinking is broken", { effort: "" }), null);
eq("refused: OpenRouter's mandatory reasoning",
  step({ endpoint: "https://openrouter.ai/api/v1", model: "a/b", provider: {} }, "Reasoning is mandatory for this endpoint and cannot be disabled.", {}), { effort: "minimal" });
eq("refused: thinking switch", step({ endpoint: "https://api.deepseek.com/v1", model: "deepseek-x", provider: {} }, "unknown field thinking", {}), { noOff: true });
eq("refused: temperature", step(gem, "Unsupported value: 'temperature'", {}), { noTemp: true });
eq("refused: something else", step(gem, "model not found", {}), null);

// ---- the target language, last thing before the lines
const sys = A.llmMessages(["a"], "zh-CN", [{ s: "x", t: "Αυτό είναι στα ελληνικά" }, { s: "y", t: "这是中文的句子没错的" }])[0].content;
eq("prompt: ends on the target", /Write every line in Simplified Chinese and in no other language[^\n]*$/.test(sys), true);
eq("prompt: a wrong earlier answer is no example", /ελληνικά/.test(sys), false);
eq("prompt: a right one is", /这是中文的句子/.test(sys), true);

for (const [text, tl, want] of [
  ["Η πόρτα δεν ήταν κλειδωμένη.", "zh-CN", false], ["The door was never locked.", "el", false],
  ["门从来没有锁过。谁告诉你的？", "zh-CN", true], ["Sarah Connor", "el", true], ["Who told you that?", "zh-CN", false], ["谁告诉你的？", "el", false], ["Τι;", "es", true],
  ["Το Netflix Original Series άρεσε σε όλους", "el", true],
  ["门从来没有锁过。谁告诉你的？", "es", false], ["La puerta nunca estuvo cerrada.", "es", true],
  ["Vrata nikad nisu bila zaključana.", "sr", true], ["♪ ♪", "el", true]
]) eq("holds: " + text + " / " + tl, A.lineHolds(text, tl), want);

(async () => {
  const run = async (replies, fn) => { c.calls.length = 0; c.replies.push(...replies); const r = await fn().catch((e) => String(e)); c.replies.length = 0; return r; };
  const T = {};
  eq("retry: only the wrong line", await run([["Η πόρτα έκλεισε τώρα.", "Then we still have time."], ["Τότε έχουμε ακόμα χρόνο."]],
    () => A.llmTranslate(["The door closed now.", "Then we still have time."], "el", T, [{ s: "z" }])), ["Η πόρτα έκλεισε τώρα.", "Τότε έχουμε ακόμα χρόνο."]);
  eq("retry: strict, without the earlier lines", c.calls, [
    { texts: ["The door closed now.", "Then we still have time."], tl: "el", strict: false, ctx: true },
    { texts: ["Then we still have time."], tl: "el", strict: true, ctx: false }]);
  eq("retry: a second wrong answer keeps the first", await run([["Sarah Jeanette Connor"], ["Sarah J. Connor again"]],
    () => A.llmTranslate(["Sarah Jeanette Connor"], "el", T)), ["Sarah Jeanette Connor"]);
  eq("retry: a failed one too", await run([["Sarah Jeanette Connor"], new Error("429")],
    () => A.llmTranslate(["Sarah Jeanette Connor"], "el", T)), ["Sarah Jeanette Connor"]);
  await run([["Όλα καλά, πάμε σπίτι."]], () => A.llmTranslate(["All good, let's go home."], "el", T));
  eq("retry: none when it holds", c.calls.length, 1);
  eq("aligned: judged as a whole", await run([["Then we still", "have time."], ["Τότε έχουμε", "ακόμα χρόνο."]],
    () => A.llmAligned(["Then we still", "have time."], "el", T)), ["Τότε έχουμε", "ακόμα χρόνο."]);

  // ---- the lane: the other language's line does not wait for this one's answer
  const l = { console, Date, setTimeout, Math };
  vm.createContext(l);
  vm.runInContext([
    "const hydrated = Promise.resolve(), cfgReady = Promise.resolve();",
    "const sleep = (ms) => new Promise((r) => setTimeout(r, ms));",
    "function tag(e, o) { return Object.assign(e, o); }",
    "function cacheNs() { return ''; } function cacheSet() {} function noteByoStatus() {} function persistGate() {} function batchContext() { return []; }",
    ...["makeLane", "flushLane", "laneBackoff", "enqueue", "pumpTakes", "takeBatch", "pump"].map(grab),
    "this.api = { makeLane, enqueue };"
  ].join("\n"), l);
  const sent = [];
  let t0 = Date.now();
  const lane = l.api.makeLane({ id: "byo", minIntervalMs: 20, backoffBaseMs: 100, backoffMaxMs: 1000, backoffShedMs: 500,
    coalesceMs: 10, maxBatch: 8, maxBatchChars: 1800, urgentSlot: true, twoTargets: true,
    send: (texts, tl) => { sent.push([tl, texts.join("+"), Date.now() - t0]); return new Promise((r) => setTimeout(() => r(texts.map((x) => tl + ":" + x)), 200)); } });
  const ask = (text, targetLang) => new Promise((resolve, reject) => l.api.enqueue(lane, { text, targetLang, urgent: true, resolve, reject }));
  const first = [ask("a", "zh"), ask("a", "el")];
  await new Promise((r) => setTimeout(r, 60));
  first.push(ask("b", "zh"), ask("b", "el"));
  eq("lane: every job answered", await Promise.all(first), ["zh:a", "el:a", "zh:b", "el:b"]);
  eq("lane: two targets side by side, one language never beside itself", sent.map((s) => s[0] + s[1]).sort(), ["ela", "elb", "zha", "zhb"]);
  eq("lane: the second language left before the first came back", sent.find((s) => s[0] === "el")[2] < 150, true);
  eq("lane: idle again", [lane.pumpingUrgent, lane.pumpingOther, lane.urgentTarget, lane.qUrgent.length], [false, false, "", 0]);

  // ---- the free lane: a line on screen may borrow one interval and pays it back
  const at = [];
  t0 = Date.now();
  const free = l.api.makeLane({ id: "gtx", minIntervalMs: 120, borrowMs: 120, backoffBaseMs: 100, backoffMaxMs: 1000, backoffShedMs: 500,
    coalesceMs: 0, maxBatch: 1, maxBatchChars: Infinity, send: (texts, tl) => { at.push(Date.now() - t0); return Promise.resolve(texts); } });
  const put = (text, targetLang, urgent) => new Promise((resolve, reject) => l.api.enqueue(free, { text, targetLang, urgent, resolve, reject }));
  await Promise.all([put("a", "zh", true), put("a", "el", true), put("b", "zh", true), put("b", "el", true)]);
  eq("free lane: the line's second language goes at once", at[1] < 60, true);
  eq("free lane: and the pace over time stays", [at[2] >= 115, at[3] >= 235], [true, true]);
  await new Promise((r) => setTimeout(r, 260));
  at.length = 0; t0 = Date.now();
  await Promise.all([put("c", "zh", false), put("d", "zh", false)]);
  eq("free lane: lines ahead borrow nothing", at[1] >= 115, true);
  await new Promise((r) => setTimeout(r, 260));
  at.length = 0; t0 = Date.now(); free.backoffMs = 100; free.gateUntil = Date.now() + 100;
  await put("e", "zh", true);
  eq("free lane: nothing is lent after a refusal", at[0] >= 95, true);
  console.log(fails ? "llm: " + fails + " of " + checks + " checks FAILED" : "llm: all " + checks + " checks pass");
  process.exit(fails ? 1 : 0);
})();
