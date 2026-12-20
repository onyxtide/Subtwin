#!/usr/bin/env node
// Fails when Subtwin's own files contain an em dash (U+2014) or a spaced en
// dash used the same way (" – "). Mario's rule: no em dashes anywhere, in
// UI text, docs or code comments. Use a period, comma, colon or parentheses.
//
//   node tools/check-text.js            check every tracked file
//   node tools/check-text.js a.js b.json check only these files (pre-commit)
"use strict";
const fs = require("fs");
const { execSync } = require("child_process");

const SKIP = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|zip|pdf|license)$/i;
const SKIP_LICENSE = /(^|\/)(LICENSE|LICENSES\/.*)$/i;
const BAD = [
  { re: /—/g, what: "em dash" },
  { re: / – /g, what: "spaced en dash" },
  { re: /\\u2014|&mdash;|&#8212;|&#x2014;/gi, what: "escaped em dash" }
];

let files = process.argv.slice(2);
if (!files.length) {
  files = execSync("git ls-files", { encoding: "utf8" }).split("\n").filter(Boolean);
}
let hits = 0;
for (const f of files) {
  const norm = f.replace(/\\/g, "/");
  if (SKIP.test(norm) || SKIP_LICENSE.test(norm) || norm === "tools/check-text.js") continue;
  let text;
  try { text = fs.readFileSync(f, "utf8"); } catch { continue; }
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    for (const b of BAD) {
      b.re.lastIndex = 0;
      if (b.re.test(line)) {
        hits++;
        if (hits <= 50) console.log(`${f}:${i + 1}: ${b.what}: ${line.trim().slice(0, 120)}`);
      }
    }
  });
}
if (hits) {
  console.error(`\n${hits} line(s) with an em dash. Use a period, comma, colon or parentheses instead.`);
  process.exit(1);
}
console.log("No em dashes. OK");
