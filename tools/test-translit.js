#!/usr/bin/env node
// Regression tests for the offline readings in translit.js.
// Usage: node tools/test-translit.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ctx = {};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "translit.js"), "utf8"), ctx);
const T = ctx.DS_TRANSLIT;

// [word, lang, expected reading]; "" = left to the dictionary
const cases = [
  ["있어", "ko", "isseo"], ["없어", "ko", "eopseo"], ["앉아", "ko", "anja"], ["읽어", "ko", "ilgeo"],
  ["볶아", "ko", "bokka"], ["싫어", "ko", "sireo"], ["좋아", "ko", "joa"], ["감사합니다", "ko", "gamsahamnida"],
  ["입니다", "ko", "imnida"], ["먹는", "ko", "meongneun"], ["작년", "ko", "jangnyeon"], ["몰라", "ko", "molla"],
  ["빨리", "ko", "ppalli"], ["신라", "ko", "silla"], ["어떻게", "ko", "eotteoke"], ["같이", "ko", "gachi"],
  ["한국어", "ko", "hangugeo"], ["사랑해", "ko", "saranghae"], ["안녕하세요", "ko", "annyeonghaseyo"],
  ["こんにちは", "ja", "konnichiwa"], ["こんばんは", "ja", "konbanwa"], ["では", "ja", "dewa"],
  ["ファン", "ja", "fan"], ["パーティー", "ja", "paatii"], ["カフェ", "ja", "kafe"], ["チェック", "ja", "chekku"],
  ["ジェット", "ja", "jetto"], ["シェイク", "ja", "sheiku"], ["ディズニー", "ja", "dizunii"], ["ティー", "ja", "tii"],
  ["ウィンドウ", "ja", "windou"], ["ありがとう", "ja", "arigatou"], ["きょう", "ja", "kyou"], ["食べる", "ja", ""],
  ["άυλος", "el", "aylos"], ["αϋπνία", "el", "aypnia"], ["προϋπόθεση", "el", "proypothesi"], ["εφηύρα", "el", "efivra"],
  ["αυτός", "el", "aftos"], ["ευχαριστώ", "el", "efcharisto"], ["Αθήνα", "el", "Athina"],
  ["شكراً", "ar", ""], ["جداً", "ar", ""], ["طبعاً", "ar", ""], ["أهلاً", "ar", ""], ["كَتَبَ", "ar", "kataba"],
  ["مَرْحَباً", "ar", "marḥaban"], ["مَرْحَبًا", "ar", "marḥaban"], ["كِتَابًا", "ar", "kitāban"], ["مَدْرَسَةٌ", "ar", "madrasatun"],
  ["כּלב", "iw", ""], ["ייִדיש", "yi", ""], ["שָׁלוֹם", "iw", "shalom"],
  ["ज़िंदगी", "hi", "ziṁdagī"], ["फ़िल्म", "hi", "film"], ["बड़ा", "hi", "baṛā"], ["ऑफ़िस", "hi", "ôfis"],
  ["डॉक्टर", "hi", "ḍôkṭar"], ["ਪੰਜਾਬੀ", "pa", "paṁjābī"], ["ਬੱਚਾ", "pa", "baccā"], ["അവൻ", "ml", "avan"],
  ["അവൾ", "ml", "avaḷ"], ["হঠাৎ", "bn", "haṭhāt"], ["என்", "ta", "en"], ["ஏன்", "ta", "ēn"],
  ["Тоҷикӣ", "tg", "Tojikī"], ["ҳаёт", "tg", "hayot"],
  ["որ", "hy", "vor"], ["ես", "hy", "yes"], ["Հայաստան", "hy", "Hayastan"],
  ["ᲡᲐᲥᲐᲠᲗᲕᲔᲚᲝ", "ka", "sakartvelo"], ["საქართველო", "ka", "sakartvelo"],
];
const needs = ["සිංහල", "བོད་སྐད", "ᲡᲐᲥᲐᲠᲗᲕᲔᲚᲝ"];

let fail = 0;
for (const [w, l, want] of cases) {
  const got = T.romanize(w, l);
  if (got !== want) { console.log(`FAIL ${l} ${w}: "${got}", want "${want}"`); fail++; }
}
for (const w of needs) if (!T.needsReading(w)) { console.log(`FAIL needsReading(${w}) is false`); fail++; }
if (fail) { console.log(`${fail} translit check(s) failed`); process.exit(1); }
console.log(`Translit: ${cases.length + needs.length} checks OK`);
