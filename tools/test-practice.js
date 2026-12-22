// node tools/test-practice.js : the "To study" practice schedule.
"use strict";
require("../practice.js");
const P = (typeof self !== "undefined" ? self : globalThis).YTDS_PRACTICE;
let bad = 0, n = 0;
const eq = (what, got, want) => {
  n++;
  if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log("FAIL " + what + "\n  got  " + JSON.stringify(got) + "\n  want " + JSON.stringify(want)); }
};
const at = (d, h) => new Date(2026, 5, d, h || 0).getTime();
const now = at(10, 21);
eq("a new word is due", P.isDue({}, now), true);
eq("first right answer: tomorrow, from midnight", P.grade({}, true, now), { box: 1, due: at(11) });
eq("due the next morning", P.isDue({ due: at(11) }, at(11, 7)), true);
eq("not due the same evening", P.isDue({ due: at(11) }, at(10, 23)), false);
let e = {};
const waits = [];
for (let i = 0; i < 8; i++) { e = P.grade(e, true, now); waits.push(Math.round((e.due - at(10)) / 864e5)); }
eq("the wait doubles and stops at 32 days", waits, [1, 2, 4, 8, 16, 32, 32, 32]);
eq("a miss starts over", P.grade({ box: 5, due: 1 }, false, now), { box: 0, due: now });
eq("right after a miss counts as a first answer", P.grade({ box: 5 }, true, now, true), { box: 1, due: at(11) });
eq("junk in the entry does not break the schedule", P.grade({ box: "x", due: null }, true, now).box, 1);
eq("a box above the last one is capped", P.grade({ box: 99 }, true, now).box, 6);
const rows = [
  { w: "new-old", t: 1 }, { w: "new-new", t: 5 },
  { w: "late", t: 2, box: 1, due: at(8) }, { w: "later", t: 9, box: 1, due: at(5) },
  { w: "future", t: 3, box: 2, due: at(20) },
];
eq("overdue first, then new ones, never the future", P.queue(rows, now).map((r) => r.w), ["later", "late", "new-new", "new-old"]);
eq("ahead changes nothing while words are due", P.queue(rows, now, true).length, 4);
const future = [{ w: "b", due: at(20) }, { w: "a", due: at(15) }];
eq("nothing due", P.queue(future, now), []);
eq("practice ahead: soonest first", P.queue(future, now, true).map((r) => r.w), ["a", "b"]);
eq("one session is capped", P.queue(Array.from({ length: 90 }, (_, i) => ({ w: "w" + i, t: i })), now).length, P.SESSION);
eq("a missed word comes back after three others", P.requeue([1, 2, 3, 4], 0), [1, 2, 3, 0, 4]);
eq("...or last when fewer are left", P.requeue([1], 0), [1, 0]);
eq("...and alone when it was the last", P.requeue([], 0), [0]);
if (bad) { console.log("practice: " + bad + " of " + n + " checks failed"); process.exit(1); }
console.log("practice: all " + n + " checks pass");
