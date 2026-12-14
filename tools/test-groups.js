// tools/test-groups.js: how content.js cuts caption fragments into sentences,
// for the voice (wide spans) and for the screen (tight spans), plus the Claude
// request shape in background.js. Run: node tools/test-groups.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
// Pull single top-level-ish functions and constants out of a big file by name,
// so the test runs the shipped code without loading the whole page script.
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

// ---- caption grouping (content.js)
const content = fs.readFileSync(path.join(root, "content.js"), "utf8");
const g = { console };
vm.createContext(g);
vm.runInContext(["PAUSE_BREAK_MS", "MAX_GROUP_WORDS", "MAX_GROUP_CHARS", "SENT_END_RE", "DISPLAY_SPAN"]
  .map((n) => grabConst(content, n)).join("\n") + "\n" + grab(content, "computeSentenceGroups") +
  "\nthis.cg = computeSentenceGroups; this.DS = DISPLAY_SPAN;", g);

// A fast talker on English auto-captions: no full stops, no pause over 600 ms,
// and YouTube's Chinese translation closing a sentence every few fragments.
const frag = [
  ["asking how to open the phone", "询问如何打开手机。"],
  ["but yeah I need to ask", "但是，是的，我需要问"],
  ["how to open the phone", "如何打开手机。"],
  ["like how do I open", "比如我如何打开"],
  ["a separate chat", "一个独立的聊天？"],
  ["and then you just", "然后你就"],
];
const list = frag.map(([text, trans], i) => ({ text, trans, start: i * 1500, end: i * 1500 + 1450, lastOff: i * 1500 + 1300 }));
const spans = (r) => r.groups.map((x) => [x.startIdx, x.endIdx]);
eq("voice: one wide span", spans(g.cg(list)), [[0, 5]]);
eq("screen: cut at the translation's full stops", spans(g.cg(list, g.DS)), [[0, 0], [1, 2], [3, 4], [5, 5]]);
const noPunct = list.map((c) => ({ ...c, trans: "x" }));
const limitsHold = (r) => r.groups.every((x) => x.endIdx - x.startIdx < 3 &&
  x.text.split(/\s+/).filter(Boolean).length <= 16);
eq("screen: three fragments and sixteen words at most", limitsHold(g.cg(noPunct, g.DS)), true);
const long = Array.from({ length: 8 }, (_, i) => ({ text: "one two three four five six seven", start: i * 900, end: i * 900 + 850, lastOff: i * 900 + 800 }));
eq("screen: long run stays within limits", limitsHold(g.cg(long, g.DS)), true);
eq("voice: same run is one wider span", spans(g.cg(noPunct)), [[0, 5]]);
eq("cue map covers every fragment", g.cg(list, g.DS).cueToGroup, [0, 1, 1, 2, 2, 3]);

// ---- Claude request shape (background.js)
const bg = fs.readFileSync(path.join(root, "background.js"), "utf8");
const b = { console, URL };
vm.createContext(b);
vm.runInContext("function tag(e, p) { return Object.assign(e, p); }\n" +
  ["isAnthropicApi", "llmAuthHeaders", "anthropicContent", "anthropicThinking", "anthropicBody", "anthropicText"]
    .map((n) => grab(bg, n)).join("\n") +
  "\nthis.api = { isAnthropicApi, llmAuthHeaders, anthropicBody, anthropicText, anthropicThinking };", b);
const A = b.api;
const claude = { protocol: "anthropic", extraHeaders: { "anthropic-dangerous-direct-browser-access": "true" } };
eq("claude headers", A.llmAuthHeaders({ provider: claude, key: "k", endpoint: "https://api.anthropic.com/v1" }),
  { "anthropic-version": "2023-06-01", "x-api-key": "k", "anthropic-dangerous-direct-browser-access": "true" });
eq("custom endpoint on anthropic.com", A.isAnthropicApi({ custom: true }, "https://api.anthropic.com/v1"), true);
eq("other endpoints keep Bearer", A.llmAuthHeaders({ provider: {}, key: "k", endpoint: "https://api.openai.com/v1" }),
  { Authorization: "Bearer k" });
const body = A.anthropicBody("claude-haiku-5-5", [
  { role: "system", content: "S" },
  { role: "user", content: [{ type: "text", text: "read" }, { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } }] },
]);
eq("system hoisted, no temperature, max_tokens set",
  [body.system, "temperature" in body, body.max_tokens > 0, body.messages.length], ["S", false, true, 1]);
eq("image as base64 block", body.messages[0].content[1],
  { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } });
eq("haiku 5.5 thinking off", A.anthropicThinking("claude-haiku-5-5"), { thinking: { type: "disabled" } });
eq("sonnet 5.5 effort low", A.anthropicThinking("claude-sonnet-5-5"), { output_config: { effort: "low" } });
eq("haiku 4.5 untouched", A.anthropicThinking("claude-haiku-4-5-20251001"), {});
eq("text blocks only", A.anthropicText({ stop_reason: "end_turn",
  content: [{ type: "thinking", thinking: "" }, { type: "text", text: "1|Hola" }] }), "1|Hola");
let refused = "";
try { A.anthropicText({ stop_reason: "refusal", content: [] }); } catch (e) { refused = e.code; }
eq("refusal is an error", refused, "badShape");

console.log(fails ? "groups: " + fails + " of " + checks + " checks FAILED" : "groups: all " + checks + " checks pass");
process.exit(fails ? 1 : 0);
