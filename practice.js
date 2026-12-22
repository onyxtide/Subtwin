// practice.js
// When a word from "To study" comes back. Plain functions over the entry kept
// in storage.local studyInfo: `box` (0 to 6, how many right answers in a row)
// and `due` (when to ask again). No storage and no page here, so the settings
// page and tools/test-practice.js run the same rules.
(function (root) {
  "use strict";
  // Days to wait after the 1st, 2nd... right answer in a row.
  const DAYS = [0, 1, 2, 4, 8, 16, 32];
  const SESSION = 20;           // words asked for in one go
  const boxOf = (e) => Math.max(0, Math.min(DAYS.length - 1, Math.floor(Number(e && e.box) || 0)));
  const dueOf = (e) => Math.max(0, Number(e && e.due) || 0);

  // Due from the start of that day, not from the hour it was answered: a word
  // practiced in the evening is ready again the next morning.
  function dayStart(now, plus) {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + plus);
    return d.getTime();
  }
  // The entry's next box and date. `missed` = it was wrong earlier in this
  // session: the right answer then only counts as a first one.
  function grade(entry, ok, now, missed) {
    if (!ok) return { box: 0, due: now };
    const box = missed ? 1 : Math.min(DAYS.length - 1, boxOf(entry) + 1);
    return { box, due: dayStart(now, DAYS[box]) };
  }
  const isDue = (entry, now) => dueOf(entry) <= now;
  // Words to ask now: the ones already practiced first (longest overdue
  // leading), then the ones never asked, newest first. `ahead` = nothing is
  // due and the reader wants to go on: the ones coming up soonest.
  function queue(rows, now, ahead) {
    const due = rows.filter((r) => isDue(r, now));
    const list = (ahead && !due.length) ? rows.slice() : due;
    const seen = (r) => dueOf(r) > 0;
    return list.sort((a, b) =>
      (seen(b) - seen(a)) || (seen(a) ? dueOf(a) - dueOf(b) : (b.t || 0) - (a.t || 0))).slice(0, SESSION);
  }
  // A missed word comes back after a few others, not at once.
  function requeue(list, item) {
    const next = list.slice();
    next.splice(Math.min(3, next.length), 0, item);
    return next;
  }
  root.YTDS_PRACTICE = { DAYS, SESSION, grade, isDue, queue, requeue };
})(typeof self !== "undefined" ? self : globalThis);
