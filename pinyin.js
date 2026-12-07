// pinyin.js — pinyin over Chinese subtitle lines, only for words the reader
// has not marked as known. Isolated world, loaded after vendor/pinyin-pro.js
// (MIT, zh-lx) and before content.js, which calls DS_PINYIN.render().
//
// Words come from the browser's own dictionary-based segmenter
// (Intl.Segmenter, granularity "word"); readings come from pinyin-pro on the
// WHOLE line, so a character that reads differently by context (银行 háng,
// 行走 xíng) gets the reading its neighbours give it.
//
// Known words live in chrome.storage.local under "knownWords" (an array of
// strings): local to this computer, never synced, never sent anywhere.
// "knownInfo" holds what the word list in the settings shows and exports:
// { word: { py, tr, lang, t } } (pinyin, translation, its language, added at).
(() => {
  "use strict";
  if (globalThis.DS_PINYIN) return;

  const HAN = /[㐀-䶿一-鿿豈-﫿]/;
  const KANA_HANGUL = /[぀-ヿ가-힯]/;
  let known = new Set();
  const listeners = new Set();

  try {
    chrome.storage.local.get({ knownWords: [] }, (got) => {
      known = new Set((got && got.knownWords) || []);
      listeners.forEach((f) => { try { f(); } catch (_e) { /* ignore */ } });
    });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== "local" || !ch.knownWords) return;
      known = new Set(ch.knownWords.newValue || []);
      listeners.forEach((f) => { try { f(); } catch (_e) { /* ignore */ } });
    });
  } catch (_e) { /* extension context gone */ }

  function setKnown(word, isKnown, meta) {
    if (!word) return;
    if (isKnown) known.add(word); else known.delete(word);
    try {
      chrome.storage.local.set({ knownWords: Array.from(known) });
      chrome.storage.local.get({ knownInfo: {} }, (got) => {
        const info = (got && got.knownInfo) || {};
        if (isKnown) {
          const prev = info[word] || {};
          info[word] = Object.assign({ t: Date.now() }, prev, meta || {},
            { py: (meta && meta.py) || prev.py || wordPinyin(word) });
        } else {
          delete info[word];
        }
        chrome.storage.local.set({ knownInfo: info });
      });
    } catch (_e) { /* ignore */ }
  }

  // The reading of a word on its own (the list and the hover card use it;
  // a subtitle line uses the in-context readings below instead).
  function wordPinyin(word) {
    try {
      return globalThis.pinyinPro.pinyin(word, { toneType: "symbol" });
    } catch (_e) { return ""; }
  }

  let segmenter = null;
  function words(text) {
    try {
      if (!segmenter) segmenter = new Intl.Segmenter("zh", { granularity: "word" });
      return Array.from(segmenter.segment(text), (s) => s.segment);
    } catch (_e) {
      return Array.from(text);              // no segmenter: one character a word
    }
  }

  // Is this line Chinese? The line's lang attribute decides when it has one;
  // without one, Han characters with no kana/hangul (so not Japanese/Korean).
  function isChinese(el, text) {
    if (!HAN.test(text)) return false;
    const lang = (el.getAttribute("lang") || "").toLowerCase();
    if (lang) return lang === "zh" || lang.indexOf("zh-") === 0 || lang === "yue";
    return !KANA_HANGUL.test(text);
  }

  // Readings for every character of the line, in context.
  function readings(text) {
    try {
      return globalThis.pinyinPro.pinyin(text, { type: "array", toneType: "symbol", nonZh: "consecutive" });
    } catch (_e) { return null; }
  }

  // Write `text` into `el`, with <ruby> over unknown words when mode is
  // "unknown" (or over every word when "all"). Returns true if it wrote
  // annotated markup, false if it left the line as plain text.
  function render(el, text, mode) {
    el.__dsRaw = text;
    if (!mode || mode === "off" || !text || !isChinese(el, text) || !globalThis.pinyinPro) {
      el.textContent = text;
      return false;
    }
    // pinyin-pro's array is per Han character (and per run of non-Han text
    // with nonZh "consecutive"); walk it alongside the characters.
    const py = readings(text);
    const chars = Array.from(text);
    const perChar = new Array(chars.length).fill("");
    if (py) {
      let k = 0;
      for (let i = 0; i < chars.length && k < py.length; i++) {
        if (HAN.test(chars[i])) { perChar[i] = py[k++]; }
        else {
          // a non-Han run is one entry: skip to its end
          let j = i;
          while (j + 1 < chars.length && !HAN.test(chars[j + 1])) j++;
          k++; i = j;
        }
      }
    }
    const frag = document.createDocumentFragment();
    let ci = 0;
    for (const w of words(text)) {
      const len = Array.from(w).length;
      const wordPy = perChar.slice(ci, ci + len).filter(Boolean).join("");
      ci += len;
      if (!HAN.test(w)) { frag.appendChild(document.createTextNode(w)); continue; }
      const isKnown = known.has(w);
      const span = document.createElement("span");
      span.className = "ytds-w" + (isKnown ? " ytds-known" : "");
      span.dataset.w = w;
      // The reading in THIS sentence, syllables spaced (the word card uses it).
      const ctxPy = perChar.slice(ci - len, ci).filter(Boolean).join(" ");
      if (ctxPy) span.dataset.py = ctxPy;
      if ((mode === "all" || !isKnown) && wordPy) {
        const ruby = document.createElement("ruby");
        ruby.appendChild(document.createTextNode(w));
        const rt = document.createElement("rt");
        rt.textContent = wordPy;
        ruby.appendChild(rt);
        span.appendChild(ruby);
      } else {
        span.textContent = w;
      }
      frag.appendChild(span);
    }
    el.textContent = "";
    el.appendChild(frag);
    return true;
  }

  globalThis.DS_PINYIN = Object.freeze({
    render,
    isKnown: (w) => known.has(w),
    setKnown,
    wordPinyin,
    count: () => known.size,
    onChange: (f) => listeners.add(f),
  });
})();
