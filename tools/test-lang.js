// tools/test-lang.js: which language the lines on screen are in, for the sites
// that give no subtitle file (HBO Max, MUBI, Cinobo). content.js asks the
// writing first and the browser's detector second; the detector is a stand-in
// here. Run: node tools/test-lang.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(root, "content.js"), "utf8");
function grab(name) {
  const i = src.indexOf("function " + name + "(");
  if (i < 0) throw new Error("missing " + name);
  let d = 0;
  for (let k = src.indexOf("{", src.indexOf(")", i)); k < src.length; k++) {
    if (src[k] === "{") d++;
    else if (src[k] === "}" && --d === 0) return src.slice(i, k + 1);
  }
  throw new Error("unbalanced " + name);
}
const kin = /const SEEN_KIN = [^\n]*;/.exec(src)[0];

let fails = 0, checks = 0;
function eq(name, got, want) {
  checks++;
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { fails++; console.log("FAIL " + name + "\n  got  " + g + "\n  want " + w); }
}

const c = { console };
c.globalThis = c;
vm.createContext(c);
vm.runInContext(fs.readFileSync(path.join(root, "sites/common/subtext.js"), "utf8"), c);
const T = c.__dsSubText;

// ---- the writing
for (const [text, script, langs] of [
  ["Ποιος σου το είπε;", "el", ["el"]], ["谁告诉你的？", "han", ["zh"]],
  ["誰が言ったの？", "kana", ["ja"]], ["누가 그랬어?", "hang", ["ko"]]
]) { const w = T.writingOf(text); eq("writing: " + text, [w.script, w.langs], [script, langs]); }
eq("writing: Latin letters name no language", T.writingOf("Who told you that?").langs.length, 0);
eq("writing: no letters", T.writingOf("♪ 12:30 ♪"), null);
eq("writing: a Latin name in a Greek line", T.writingOf("Η Sarah έφυγε νωρίς.").script, "el");
eq("written in", [T.writtenIn("el", "el"), T.writtenIn("el", "latn"), T.writtenIn("es", "latn"), T.writtenIn("sr", "latn")], [true, false, true, true]);

// ---- a run of lines
// sure(text) is the detector: [code, reliable] by what the line holds.
const WORDS = { en: /\b(the|you|told|still|have|with)\b/i, es: /\b(nunca|quién|todavía|contigo|más|que)\b/i, pt: /\b(não|você|ainda|mais|que)\b/i };
function run(pair, lines, detector) {
  const x = { console, settings: { learnLang: pair[0], targetLang: pair[1] },
    chrome: { runtime: {}, i18n: { detectLanguage: (t, cb) => {
      const hit = detector ? detector(t) : Object.keys(WORDS).filter((k) => WORDS[k].test(t)).map((k) => [k, true])[0];
      cb(hit ? { isReliable: hit[1], languages: [{ language: hit[0], percentage: hit[1] ? 98 : 50 }] } : { isReliable: false, languages: [] });
    } } } };
  x.globalThis = x;
  x.__dsSubText = T;
  vm.createContext(x);
  vm.runInContext(['let seenLang = "", seenScript = "", seenRecent = [], seenVote = "";', kin,
    ...["seenCode", "voteLang", "detectLang", "readLineLang"].map(grab),
    "this.read = (t) => { let d = 0; readLineLang(t, () => d++); return [seenLang, d]; };"].join("\n"), x);
  return lines.map((t) => { const [l, d] = x.read(t); if (d !== 1) eq("answered once: " + t, d, 1); return l; });
}
const ZE = ["zh-CN", "el"];
eq("Greek subtitles", run(ZE, ["Ποιος σου το είπε αυτό;"]), ["el"]);
eq("English subtitles", run(ZE, ["Who told you that, then?"]), ["en"]);
eq("Chinese subtitles, simplified and traditional", [run(ZE, ["谁告诉你的？"]), run(ZE, ["我們還有時間嗎？"])], [["zh-Hans"], ["zh-Hant"]]);
eq("English, then the reader picks Greek", run(ZE, ["Who told you that, then?", "Την είδα να φεύγει.", "Ναι."]), ["en", "el", "el"]);
eq("a name in other letters changes nothing", run(ZE, ["Ποιος σου το είπε αυτό;", "Sarah!", "OK.", "Την είδα."]), ["el", "el", "el", "el"]);
eq("one foreign line is not a change", run(["es", "en"], ["Who told you that, then?", "Nunca más, cariño mío.", "Then we still have time."]), ["en", "en", "en"]);
eq("two in a row are", run(["es", "en"], ["Who told you that, then?", "Nunca más, cariño mío.", "Quién te ha dicho eso."]), ["en", "en", "es"]);
eq("a detector that is not sure, but names one of the pair", run(["es", "en"], ["No. Vamos, corre ya."], () => ["es", false]), ["es"]);
eq("not sure and not of the pair", run(["es", "en"], ["No. Vamos, corre ya."], () => ["gl", false])[0], "es");
eq("not sure at all: Latin letters are no language of this pair", run(ZE, ["Hm, wait a bit now."], () => null), ["und"]);
eq("not sure at all, and the pair has Latin letters: left open", run(["es", "el"], ["Hm, wait a bit now."], () => null), [""]);
eq("Danish and Norwegian: the reader's own", run(["no", "en"], ["Vi har stadig tid nok."], () => ["da", true]), ["no"]);
eq("a music note says nothing", run(ZE, ["♪", "Ποιος σου το είπε αυτό;", "♪"]), ["", "el", "el"]);
eq("Japanese with a line of kanji only", run(["ja", "en"], ["誰が言ったの？", "絶対反対"]), ["ja", "ja"]);
eq("Cantonese is what the reader learns", run(["yue", "en"], ["我們還有時間嗎？"]), ["yue"]);

console.log(fails ? "lang: " + fails + " of " + checks + " checks FAILED" : "lang: all " + checks + " checks pass");
process.exit(fails ? 1 : 0);
