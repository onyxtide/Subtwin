// subparse.js: subtitle files of the reader's own (SRT, WebVTT, ASS/SSA) to
// the cue shape every adapter posts: { start, dur, text, lastOff } in ms.
// Content-script side. The readers themselves live in sites/common/subtext.js,
// which the page-world adapters load too, so a file the reader opens and a
// track the site serves are read by the same code.
(function () {
  "use strict";
  const T = globalThis.__dsSubText;
  function parse(text, name) {
    const h = String(text || "").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
    const isAss = /\.(ass|ssa)$/i.test(name || "") || /^\s*\[Script Info\]/i.test(h);
    const cues = isAss ? T.parseAss(h) : T.parseTimed(h);
    cues.sort((a, b) => a.start - b.start);
    return cues;
  }
  globalThis.DS_SUBPARSE = { parse };
})();
