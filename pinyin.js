// pinyin.js: pinyin over Chinese subtitle lines, only for words the reader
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
  // Words starred "to study" on the word card: studyInfo {word: {py, tr, lang, l, t}}.
  let study = new Set();
  const listeners = new Set();
  const fire = () => listeners.forEach((f) => { try { f(); } catch (_e) { /* ignore */ } });

  try {
    chrome.storage.local.get({ knownWords: [], studyInfo: {} }, (got) => {
      known = new Set((got && got.knownWords) || []);
      study = new Set(Object.keys((got && got.studyInfo) || {}));
      fire();
    });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== "local" || (!ch.knownWords && !ch.studyInfo)) return;
      if (ch.knownWords) known = new Set(ch.knownWords.newValue || []);
      if (ch.studyInfo) study = new Set(Object.keys(ch.studyInfo.newValue || {}));
      fire();
    });
  } catch (_e) { /* extension context gone */ }

  // Known words are stored as written for Chinese, Japanese and the like, and
  // lower-cased for scripts with capitals ("Casa" and "casa" are one word).
  function keyOf(word) {
    return /[A-Za-z\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff\u0530-\u058f\u10a0-\u10ff]/.test(word)
      ? word.toLowerCase() : word;
  }

  function setKnown(word, isKnown, meta) {
    if (!word) return;
    word = keyOf(word);
    if (isKnown) known.add(word); else known.delete(word);
    if (isKnown && study.has(word)) setStudy(word, false);
    try {
      chrome.storage.local.set({ knownWords: Array.from(known) });
      chrome.storage.local.get({ knownInfo: {} }, (got) => {
        const info = (got && got.knownInfo) || {};
        if (isKnown) {
          const prev = info[word] || {};
          info[word] = Object.assign({ t: Date.now() }, prev, meta || {},
            { py: (meta && meta.py) || prev.py || readingOf(word, (meta && meta.l) || prev.l) });
        } else {
          delete info[word];
        }
        chrome.storage.local.set({ knownInfo: info });
      });
    } catch (_e) { /* ignore */ }
  }

  // A word is in one list at a time: starring a known word moves it to
  // "to study", and marking a studied word known takes it off that list.
  function setStudy(word, on, meta) {
    if (!word) return;
    word = keyOf(word);
    if (on) study.add(word); else study.delete(word);
    try {
      chrome.storage.local.get({ studyInfo: {} }, (got) => {
        const info = (got && got.studyInfo) || {};
        if (on) {
          const prev = info[word] || {};
          info[word] = Object.assign({ t: Date.now() }, prev, meta || {},
            { py: (meta && meta.py) || prev.py || readingOf(word, (meta && meta.l) || prev.l) });
        } else {
          delete info[word];
        }
        chrome.storage.local.set({ studyInfo: info });
      });
    } catch (_e) { /* ignore */ }
    if (on && known.has(word)) setKnown(word, false);
  }

  function readingOf(word, lang) {
    if (HAN.test(word) && !/^(ja|ko)/.test(String(lang || ""))) return wordPinyin(word);
    const T = globalThis.DS_TRANSLIT;
    return T ? T.romanize(word, lang) : "";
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

  // ---- every other learning language ----------------------------------
  // Words of the learning-language line become hoverable, clickable spans,
  // with a reading over the new ones when the script is not Latin: offline
  // from translit.js where the letters can be read one by one, otherwise
  // asked of the service worker once per line and drawn when it answers.
  const baseLang = (l) => String(l || "").toLowerCase().split(/[-_]/)[0];
  const remote = new Map();                // "lang|word" -> reading ("" = none)
  const asked = new Set();
  let askTimer = 0;
  const askQueue = new Map();               // lang -> Set(words)
  function readingFor(word, lang) {
    const T = globalThis.DS_TRANSLIT;
    if (!T || !T.needsReading(word)) return "";
    const off = T.romanize(word, lang);
    if (off) return off;
    const k = baseLang(lang) + "|" + word;
    if (remote.has(k)) return remote.get(k);
    if (!asked.has(k)) {
      asked.add(k);
      if (!askQueue.has(lang)) askQueue.set(lang, new Set());
      askQueue.get(lang).add(word);
      clearTimeout(askTimer);
      askTimer = setTimeout(flushAsk, 60);
    }
    return "";
  }
  function flushAsk() {
    for (const [lang, set] of askQueue) {
      const words = Array.from(set);
      askQueue.delete(lang);
      try {
        chrome.runtime.sendMessage({ type: "romanize", words, lang }, (resp) => {
          void chrome.runtime.lastError;
          const got = (resp && resp.readings) || {};
          let any = false;
          for (const w of words) {
            const r = String(got[w] || "");
            remote.set(baseLang(lang) + "|" + w, r);
            if (r) any = true;
          }
          if (any) listeners.forEach((f) => { try { f(); } catch (_e) { /* ignore */ } });
        });
      } catch (_e) { /* extension context gone */ }
    }
  }
  function sameLang(a, b) {
    const x = baseLang(a), y = baseLang(b);
    if (!x || !y) return false;
    const alias = { he: "iw", tl: "fil", nb: "no" };
    return (alias[x] || x) === (alias[y] || y);
  }
  let segCache = { lang: "", seg: null };
  function wordSegments(text, lang) {
    try {
      if (segCache.lang !== lang) {
        segCache = { lang, seg: new Intl.Segmenter(lang === "iw" ? "he" : lang, { granularity: "word" }) };
      }
      return Array.from(segCache.seg.segment(text), (s) => ({ text: s.segment, word: !!s.isWordLike }));
    } catch (_e) {
      return text.split(/(\s+)/).map((t) => ({ text: t, word: /\S/.test(t) }));
    }
  }
  function renderWords(el, text, mode, lang) {
    const frag = document.createDocumentFragment();
    let annotated = false;
    for (const seg of wordSegments(text, lang)) {
      if (!seg.word) { frag.appendChild(document.createTextNode(seg.text)); continue; }
      const w = seg.text;
      const isKnown = known.has(keyOf(w));
      const span = document.createElement("span");
      span.className = "ytds-w" + (isKnown ? " ytds-known" : "") + (study.has(keyOf(w)) ? " ytds-study" : "");
      span.dataset.w = w;
      span.dataset.l = lang;
      const reading = (mode === "all" || !isKnown) ? readingFor(w, lang) : "";
      if (reading) {
        span.dataset.py = reading;
        const ruby = document.createElement("ruby");
        ruby.appendChild(document.createTextNode(w));
        const rt = document.createElement("rt");
        rt.textContent = reading;
        ruby.appendChild(rt);
        span.appendChild(ruby);
        annotated = true;
      } else {
        span.textContent = w;
      }
      frag.appendChild(span);
    }
    el.textContent = "";
    el.appendChild(frag);
    return annotated;
  }

  // Write `text` into `el`, with <ruby> over unknown words when mode is
  // "unknown" (or over every word when "all"). Returns true if it wrote
  // annotated markup, false if it left the line as plain text.
  // learnLang: the language being learned. A line in that language (other
  // than Chinese, which keeps its own path below) gets word spans and
  // readings for every script.
  function render(el, text, mode, learnLang) {
    el.__dsRaw = text;
    if (!mode || mode === "off" || !text) { el.textContent = text; return false; }
    const lineLang = el.getAttribute("lang") || "";
    const zh = isChinese(el, text) && globalThis.pinyinPro;
    if (!zh) {
      if (learnLang && !/^(zh|yue)/.test(baseLang(learnLang)) && sameLang(lineLang || learnLang, learnLang)) {
        return renderWords(el, text, mode, lineLang || learnLang);
      }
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
      span.className = "ytds-w" + (isKnown ? " ytds-known" : "") + (study.has(w) ? " ytds-study" : "");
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
    isKnown: (w) => known.has(keyOf(w)),
    keyOf,
    readingFor,
    // Readings came from another source now (AI on/off): ask again.
    clearReadings: () => remote.clear(),
    setKnown,
    isStudy: (w) => study.has(keyOf(w)),
    setStudy,
    readingOf,
    wordPinyin,
    count: () => known.size,
    onChange: (f) => listeners.add(f),
  });
})();
