// ocr/offscreen.js: the extension's offscreen page (background.js opens it
// when a picture is first read). Runs Tesseract in a worker of its own: a
// content script cannot start an extension worker inside a web page, and a
// service worker cannot start one at all.
//
// Messages (from background.js only, marked target: "ocr-offscreen"):
//   { op: "prepare", lang }        -> { ok }            (loads/downloads the model)
//   { op: "read", lang, image }    -> { ok, lines: [{ text, conf }] }
// The model files come from jsDelivr the first time and are kept in this
// page's IndexedDB after that.
(() => {
  "use strict";
  const workers = new Map();      // lang -> Promise<worker>
  const psmOf = new Map();        // lang -> page layout the worker is set to
  const queueOf = new Map();      // lang -> the read in progress (one at a time per worker)
  let lastUse = Date.now();
  const IDLE_MS = 3 * 60 * 1000;  // memory back after three quiet minutes

  function workerFor(lang) {
    let p = workers.get(lang);
    if (p) return p;
    p = (async () => {
      const w = await Tesseract.createWorker(lang, 1 /* LSTM only */, {
        workerPath: chrome.runtime.getURL("vendor/tesseract/worker.min.js"),
        corePath: chrome.runtime.getURL("vendor/tesseract/tesseract-core-simd-lstm.wasm.js"),
        workerBlobURL: false,
      });
      // One block of text, one or two lines: how subtitles are laid out.
      // The pictures carry no resolution: without one Tesseract guesses (and
      // logs "Invalid resolution 0 dpi"). 300 is what its models expect.
      await w.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1",
        user_defined_dpi: "300" });
      psmOf.set(lang, "6");
      return w;
    })();
    workers.set(lang, p);
    p.catch(() => workers.delete(lang));
    return p;
  }

  function linesOf(data) {
    const out = [];
    for (const b of (data && data.blocks) || []) {
      for (const para of b.paragraphs || []) {
        for (const ln of para.lines || []) out.push({ text: ln.text || "", conf: ln.confidence });
      }
    }
    if (!out.length && data && data.text) out.push({ text: data.text, conf: data.confidence });
    return out;
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (!msg || msg.target !== "ocr-offscreen") return;
    if (sender.id !== chrome.runtime.id) return;
    lastUse = Date.now();
    (async () => {
      try {
        const w = await workerFor(String(msg.lang || ""));
        if (msg.op === "prepare") { reply({ ok: true }); return; }
        if (msg.op === "read") {
          // "7" (one line) when the strip holds a single line: Tesseract then
          // skips looking for a page layout, which is most of its time on a
          // strip this small. "6" (a block) for two lines.
          const psm = msg.psm === "7" ? "7" : "6";
          const lang = String(msg.lang || "");
          // One read at a time per worker: two tabs reading at once could
          // otherwise switch the layout mode under each other's reading.
          const job = (queueOf.get(lang) || Promise.resolve()).catch(() => {}).then(async () => {
            if (psmOf.get(lang) !== psm) { await w.setParameters({ tessedit_pageseg_mode: psm }); psmOf.set(lang, psm); }
            return w.recognize(msg.image, {}, { text: true, blocks: true });
          });
          queueOf.set(lang, job);
          const r = await job;
          if (queueOf.get(lang) === job) queueOf.delete(lang);
          reply({ ok: true, lines: linesOf(r.data) });
          return;
        }
        reply({ ok: false, code: "badOp" });
      } catch (e) {
        reply({ ok: false, code: /fetch|network|load/i.test(String(e && e.message || e)) ? "model" : "ocr",
          detail: String(e && e.message || e).slice(0, 200) });
      }
    })();
    return true;
  });

  setInterval(async () => {
    if (!workers.size || Date.now() - lastUse < IDLE_MS) return;
    const all = [...workers.values()];
    workers.clear();
    psmOf.clear();
    queueOf.clear();
    for (const p of all) { try { (await p).terminate(); } catch (_e) { /* ignore */ } }
  }, 30000);
})();
