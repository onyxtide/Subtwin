#!/usr/bin/env node
// Regression tests for the Chinese word split and readings in pinyin.js.
// Runs pinyin.js and vendor/pinyin-pro.js in Node (ICU Intl.Segmenter, the
// same segmenter Chrome uses) with a tiny fake DOM. Usage: node tools/test-pinyin.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
function mkEl() {
  return {
    children: [], attrs: {}, dataset: {}, className: "", _t: "",
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    appendChild(c) { if (c.frag) this.children.push(...c.children); else this.children.push(c); return c; },
    set textContent(v) { this._t = v; this.children = []; },
    get textContent() { return this._t + this.children.map((c) => c.textContent).join(""); },
  };
}
const document = {
  createElement: mkEl,
  createTextNode: (t) => ({ text: true, textContent: t }),
  createDocumentFragment: () => Object.assign(mkEl(), { frag: true }),
};
const ctx = {
  document, Intl, console, setTimeout, clearTimeout,
  chrome: { storage: { local: { get() {}, set() {} }, onChanged: { addListener() {} } }, runtime: { sendMessage() {} } },
};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, "vendor/pinyin-pro.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(root, "pinyin.js"), "utf8"), ctx);

// Each case: the line, then "word=reading" for the words to check (reading
// with syllables spaced, "" for a word that gets no reading).
const cases = [
  ["你好恶毒的心肠", ["你=nǐ", "好=hǎo", "恶毒=è dú", "的=de", "心肠=xīn cháng"]],
  ["你好漂亮啊", ["你=nǐ", "好=hǎo", "漂亮=piào liang", "啊=a"]],
  ["你好", ["你好=nǐ hǎo"]],
  ["你好，请问", ["你好=nǐ hǎo", "请问=qǐng wèn"]],
  ["你好吗", ["你好=nǐ hǎo", "吗=ma"]],
  ["你好啊！", ["你好=nǐ hǎo", "啊=a"]],
  ["你好呀", ["你好=nǐ hǎo", "呀=ya"]],
  ["他的银行行长在行走", ["银行=yín háng", "行长=háng zhǎng", "在=zài", "行走=xíng zǒu"]],
  ["我很好奇", ["我=wǒ", "很=hěn", "好奇=hào qí"]],
  ["她的性格很好斗", ["很=hěn", "好斗=hào dòu"]],
  ["你好意思说吗", ["你=nǐ", "好意思=hǎo yì si", "说=shuō", "吗=ma"]],
  ["太重了要重新称重量", ["了=le", "重新=chóng xīn", "重量=zhòng liàng"]],
  ["为了解决这个问题", ["为了=wèi le", "解决=jiě jué"]],
  ["202〇年你好世界", ["〇=líng", "年=nián", "世界=shì jiè"]],
  ["〇，你好世界", ["〇=líng", "世界=shì jiè"]],
  ["㐀，你好世界", ["世界=shì jiè"]],
  ["㐀㐁你好世界", ["世界=shì jiè"]],
  ["豈，你好世界", ["世界=shì jiè"]],
];

function tokens(line) {
  const el = mkEl();
  el.setAttribute("lang", "zh-CN");
  ctx.DS_PINYIN.render(el, line, "all", "zh-CN");
  return el.children.filter((c) => !c.text).map((c) => ({ w: c.dataset.w, py: c.dataset.py || "" }));
}

let fail = 0;
for (const [line, want] of cases) {
  const got = tokens(line);
  // no reading may hold anything but pinyin letters and spaces
  for (const t of got) {
    if (/[^a-zA-Zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜüêńňǹḿ\s]/.test(t.py)) {
      console.log(`FAIL ${line}: reading of ${t.w} is "${t.py}"`); fail++;
    }
  }
  for (const pair of want) {
    const [w, py] = pair.split("=");
    const hit = got.find((t) => t.w === w);
    if (!hit) { console.log(`FAIL ${line}: no word ${w} (got ${got.map((t) => t.w).join(" | ")})`); fail++; continue; }
    if (hit.py !== py) { console.log(`FAIL ${line}: ${w} read "${hit.py}", want "${py}"`); fail++; }
  }
}
if (fail) { console.log(`${fail} pinyin check(s) failed`); process.exit(1); }
console.log(`Pinyin: ${cases.length} lines OK`);
