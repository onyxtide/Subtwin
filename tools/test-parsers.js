// tools/test-parsers.js: the shared subtitle readers (sites/common/subtext.js)
// on the cases the v1.6 audit found. Run: node tools/test-parsers.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const ctx = { console };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, "sites/common/subtext.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(root, "subparse.js"), "utf8"), ctx);
const T = ctx.__dsSubText;
const P = ctx.DS_SUBPARSE;

let fails = 0, checks = 0;
function eq(name, got, want) {
  checks++;
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { fails++; console.log("FAIL " + name + "\n  got  " + g + "\n  want " + w); }
}
const texts = (cues) => cues.map((c) => c.text);

// ---- language codes
eq("iw = he", T.isSameLang("iw", "he"), true);
eq("in = id", T.isSameLang("in", "id-ID"), true);
eq("nb = no", T.isSameLang("nb", "no"), true);
eq("nn = no", T.isLangOf("nn-NO", "nb"), true);
eq("tl = fil", T.isSameLang("tl", "fil"), true);
eq("underscore", T.isSameLang("pt_BR", "pt"), true);
eq("Hans-CN vs CN", T.isSameLang("zh-Hans-CN", "zh-CN"), true);
eq("Hant-TW vs HK", T.isSameLang("zh-Hant-TW", "zh-HK"), true);
eq("Hans vs Hant is a conversion", T.isSameLang("zh-TW", "zh-CN"), false);
eq("Hans vs Hant is Chinese", T.isLangOf("zh-TW", "zh-CN"), true);
eq("en vs es", T.isLangOf("en", "es"), false);
eq("empty", T.isLangOf("", "en"), false);

// ---- wrapped lines
eq("Thai join", T.cleanLine("สวัสดี\nครับ"), "สวัสดีครับ");
eq("Khmer join", T.cleanLine("សួស្តី\nបង"), "សួស្តីបង");
eq("Burmese join", T.cleanLine("မင်္ဂလာ\nပါ"), "မင်္ဂလာပါ");
eq("Ext B join", T.cleanLine("\u{20BB7}\n家"), "\u{20BB7}家");
eq("Latin join", T.cleanLine("hello\nthere"), "hello there");

// ---- entities: one pass
eq("&amp;lt; stays text", T.decode("a &amp;lt; b"), "a &lt; b");
eq("&#39; &quot; &apos;", T.decode("&#39;x&quot;&apos;"), "'x\"'");
eq("&rlm; &lrm;", T.decode("a&rlm;b&lrm;"), "ab");
eq("hex", T.decode("&#x4E2D;&#25991;"), "中文");
eq("unknown kept", T.decode("&bogus;"), "&bogus;");

// ---- WebVTT
const vtt = [
  "WEBVTT",
  "",
  "NOTE this cue is commented out",
  "00:00:00.000 --> 00:00:01.000",
  "hidden",
  "",
  "STYLE",
  "::cue { color: red }",
  "",
  "00:00:01.000 --> 00:00:02.000",
  "<ruby>東京<rp>(</rp><rt>とうきょう</rt><rp>)</rp></ruby>に<ruby>行<rt>い</rt></ruby>く",
  "   ",
  "00:00:02.000 --> 00:00:03.000",
  "x < 5 and y > 2",
  "",
  "00:00:03.000 --> 00:00:04.000",
  "<v Bob>Tom &amp; Jerry</v> <00:00:03.500><c.yellow>run</c>",
].join("\n");
eq("vtt", texts(P.parse(vtt, "a.vtt")), ["東京に行く", "x < 5 and y > 2", "Tom & Jerry run"]);

// ---- SRT: two speakers with the same times are one cue, both lines kept
const srt = [
  "1", "00:00:01,000 --> 00:00:02,000", "No way",
  "", "2", "00:00:01,000 --> 00:00:02,000", "No",
  "", "3", "00:00:03,000 --> 00:00:04,000", "你好",
  "", "4", "00:00:03,000 --> 00:00:04,000", "再见",
].join("\r\n");
eq("srt speakers", texts(P.parse(srt, "a.srt")), ["No way No", "你好 再见"]);

// ---- ASS
const ass = [
  "[Script Info]", "Title: x", "",
  "[Events]",
  "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  "Dialogue: 0,0:00:01.00,0:00:02.00,Subtitle,,0,0,0,,Hello",
  "Dialogue: 0,0:00:01.00,0:00:02.00,Subtitle,,0,0,0,,Hello",
  "Dialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,I",
  "Dialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,I think so",
  "Dialogue: 0,0:00:05.00,0:00:06.00,Signs,,0,0,0,,EXIT",
  "Dialogue: 0,0:00:05.00,0:00:06.00,Default,,0,0,0,,{\\pos(10,10)}Shop sign",
  "Dialogue: 0,0:00:07.00,0:00:08.00,Default,,0,0,0,template line,{\\k10}ka",
  "Dialogue: 0,0:00:09.00,0:00:10.00,Default,,0,0,0,,Let me move (closer)",
  "Dialogue: 0,0:00:11.00,0:00:12.00,MainSubtitle,,0,0,0,,{\\i1}Bye{\\i0}\\Nnow",
].join("\n");
eq("ass", texts(P.parse(ass, "a.ass")), ["Hello", "I I think so", "Let me move (closer)", "Bye now"]);

console.log(fails ? `${fails} of ${checks} checks failed` : `parsers: all ${checks} checks pass`);
process.exit(fails ? 1 : 0);
