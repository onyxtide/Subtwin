// pinyin.js: pinyin over Chinese subtitle lines, only for words the reader
// has not marked as known. Isolated world, loaded after vendor/pinyin-pro.js
// (MIT, zh-lx) and before content.js, which calls DS_PINYIN.render().
//
// Words come from the browser's own dictionary-based segmenter
// (Intl.Segmenter, granularity "word"), checked against pinyin-pro's own
// word split (zhTokens below). Readings come from pinyin-pro on the WHOLE
// line, so a character that reads differently by context (银行 háng,
// 行走 xíng) gets the reading its neighbours give it, but never a reading
// from a word that only exists across two real words (好恶 in 你好恶毒,
// 在行 in 在行走): such a word is either taken as the split (很好奇 is
// 很 + 好奇) or refused, and then each word is read on its own.
//
// Known words live in chrome.storage.local under "knownWords" (an array of
// strings): local to this computer, never synced, never sent anywhere.
// "knownInfo" holds what the word list in the settings shows and exports:
// { word: { py, tr, lang, t } } (pinyin, translation, its language, added at).
(() => {
  "use strict";
  if (globalThis.DS_PINYIN) return;

  // Han characters, plus 〇 (líng, as in 二〇二六年) and the supplementary planes.
  const HAN = /[\u3007\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{3134f}]/u;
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
    return /[A-Za-z\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff\u0530-\u058f\u10a0-\u10ff\u1c90-\u1cbf\u1e00-\u1eff\u1f00-\u1fff]/.test(word)
      ? word.toLowerCase() : word;
  }

  // Changes to the lists go to the extension's worker, which applies them
  // one after another: read, change and write from here raced the Word
  // Thesaurus page (and two quick clicks raced each other), and one of them
  // was lost. The sets here update at once, so the line repaints right away.
  function vocabOps(ops) {
    try {
      chrome.runtime.sendMessage({ type: "vocabEdit", ops }, () => { void chrome.runtime.lastError; });
    } catch (_e) { /* extension reloaded: the page will be reloaded too */ }
  }
  function listOp(list, word, on, meta) {
    if (!on) return { list, word, entry: null };
    return { list, word, merge: true, entry: Object.assign({}, meta || {}),
      pyFallback: (meta && meta.py) ? "" : readingOf(word, meta && meta.l) };
  }
  function setKnown(word, isKnown, meta) {
    if (!word) return;
    word = keyOf(word);
    if (isKnown) known.add(word); else known.delete(word);
    const ops = [listOp("known", word, isKnown, meta)];
    // A word is in one list at a time.
    if (isKnown && study.has(word)) { study.delete(word); ops.push(listOp("study", word, false)); }
    vocabOps(ops);
  }

  // A word is in one list at a time: starring a known word moves it to
  // "to study", and marking a studied word known takes it off that list.
  function setStudy(word, on, meta) {
    if (!word) return;
    word = keyOf(word);
    if (on) study.add(word); else study.delete(word);
    const ops = [listOp("study", word, on, meta)];
    if (on && known.has(word)) { known.delete(word); ops.push(listOp("known", word, false)); }
    vocabOps(ops);
  }

  function readingOf(word, lang) {
    if (HAN.test(word) && !/^(ja|ko|yue)/.test(String(lang || ""))) return wordPinyin(word);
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

  // Readings for every character of the line, in context: one entry per
  // code point ("" where pinyin-pro has no reading), so they line up with
  // Array.from(text) whatever the line holds (〇, rare characters, digits).
  function readings(text) {
    try {
      const all = globalThis.pinyinPro.pinyin(text, { type: "all", toneType: "symbol" });
      const chars = Array.from(text);
      if (!Array.isArray(all) || all.length !== chars.length) return null;
      return all.map((x) => (x && x.isZh && x.pinyin) ? String(x.pinyin) : "");
    } catch (_e) { return null; }
  }
  // pinyin-pro's own split of the line (its dictionary only holds words with
  // a character that has several readings, so most of it is single
  // characters): the end offsets, in code points, of its multi-character
  // words.
  function ppWords(text) {
    try {
      const P = globalThis.pinyinPro;
      const segs = P.segment(text, { format: P.OutputFormat.ZhSegment });
      const out = [];
      let at = 0;
      for (const w of segs) {
        const n = Array.from(String(w)).length;
        if (n > 1) out.push({ start: at, end: at + n });
        at += n;
      }
      return at === Array.from(text).length ? out : null;
    } catch (_e) { return null; }
  }
  // Characters that, glued in front of a word by the browser's segmenter,
  // make a pseudo-word (很好, 你好 in 你好意思): pinyin-pro's word that starts
  // right after one of them may take the rest.
  const LEAD = new Set(Array.from("你我他她它很太真挺最更都也还就不没再又才好"));
  const ZH_HELLO_TAIL = new Set(Array.from("吗啊呀呢吧哇嘛"));
  const TAIL_SPLIT = new Set(Array.from("啊呀吗呢哇"));
  const PARTICLE = new Set(Array.from("吗啊呀呢吧哇嘛了的地得着过么"));
  // The line's words with their readings, as [{ w, py: [syllables] }] (py
  // is null for text that is not Chinese).
  function zhTokens(text) {
    const chars = Array.from(text);
    // 1. the browser's words, as code-point spans
    let toks = [];
    let at = 0;
    for (const w of words(text)) {
      const n = Array.from(w).length;
      toks.push({ start: at, end: at + n });
      at += n;
    }
    if (at !== chars.length) toks = chars.map((_c, i) => ({ start: i, end: i + 1 }));
    // "你好" before more Chinese that is not a question or exclamation tail is
    // 你 + 好 (你好漂亮, 你好恶毒), not the greeting.
    const split = [];
    for (const t of toks) {
      const w = chars.slice(t.start, t.end).join("");
      const next = chars[t.end] || "";
      const n = t.end - t.start;
      if (w === "你好" && next && HAN.test(next) && !ZH_HELLO_TAIL.has(next)) {
        split.push({ start: t.start, end: t.start + 1 }, { start: t.start + 1, end: t.end });
      } else if (n > 1 && HAN.test(w) && TAIL_SPLIT.has(chars[t.end - 1])) {
        // a closing particle glued to the word before it (好啊, 是吗) is its own word
        split.push({ start: t.start, end: t.end - 1 }, { start: t.end - 1, end: t.end });
      } else split.push(t);
    }
    toks = split;
    // 你 | 好啊 from the segmenter, once 啊 is split off, is the greeting 你好
    // before a tail particle (你好啊, 你好呀), as 你好吗 already is.
    for (let i = 0; i + 1 < toks.length; i++) {
      const a = toks[i], b = toks[i + 1];
      if (a.end - a.start !== 1 || b.end - b.start !== 1 || a.end !== b.start) continue;
      if (chars[a.start] !== "你" || chars[b.start] !== "好") continue;
      const next = chars[b.end] || "";
      if (next && HAN.test(next) && !ZH_HELLO_TAIL.has(next)) continue;
      toks.splice(i, 2, { start: a.start, end: b.end });
    }
    // 2. pinyin-pro's words that cross the browser's word boundaries
    const pw = ppWords(text) || [];
    const bad = [];                          // refused: read their neighbours alone
    for (const s of pw) {
      const inside = toks.filter((t) => t.end > s.start && t.start < s.end);
      const crosses = inside.some((t) => t.start < s.start || t.end > s.end);
      if (!crosses) {
        // one word of pinyin-pro's over several whole browser words (你 好 意思
        // after the 你好 split above): it is the word.
        if (inside.length > 1) {
          toks = toks.filter((t) => !(t.end > s.start && t.start < s.end)).concat({ start: s.start, end: s.end })
            .sort((a, b) => a.start - b.start);
        }
        continue;
      }
      const first = inside[0], last = inside[inside.length - 1];
      // Taken when it ends where a browser word ends and, if it starts inside
      // one, only a lead character (很, 你...) is left in front of it.
      const okEnd = last.end === s.end;
      const lead = first.start < s.start
        ? chars.slice(first.start, s.start).join("") : "";
      const okStart = first.start === s.start || (Array.from(lead).length === 1 && LEAD.has(lead));
      // ...and what it takes whole is more than a sentence particle (好啊 in
      // 你好啊 is the greeting plus 啊).
      const whole = inside.filter((t) => t.start >= s.start && t.end <= s.end)
        .map((t) => chars.slice(t.start, t.end).join(""));
      const okBody = whole.some((w) => !PARTICLE.has(w));
      if (okEnd && okStart && okBody) {
        const keep = toks.filter((t) => !(t.end > s.start && t.start < s.end));
        if (first.start < s.start) keep.push({ start: first.start, end: s.start });
        keep.push({ start: s.start, end: s.end });
        toks = keep.sort((a, b) => a.start - b.start);
      } else {
        bad.push(s);
      }
    }
    // 3. readings: the line's own, unless a refused cross word touched the token
    const ctx = readings(text);
    return toks.map((t) => {
      const w = chars.slice(t.start, t.end).join("");
      if (!HAN.test(w)) return { w, py: null };
      const touched = bad.some((s) => t.end > s.start && t.start < s.end);
      let py = ctx && !touched ? ctx.slice(t.start, t.end) : null;
      if (!py) {
        const own = readings(w);
        py = own || [];
      }
      return { w, py: py.filter(Boolean) };
    });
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
  const askQueue = new Map();               // "lang\u0001line" -> Set(words)
  // Where a word's reading depends on the sentence (Japanese 今日 kyō or
  // konnichi, unvowelled Arabic كتب kataba or kutub, Hebrew, Cantonese), the
  // AI model reads it in its line: the reading is kept per line, not once
  // for the whole tab. Only with "AI word cards" on: the free endpoint reads
  // a word on its own either way.
  const CTX_LANGS = new Set(["ja", "yue", "ar", "fa", "ur", "he", "iw"]);
  let ctxOn = false;
  try {
    chrome.storage.sync.get({ wordAi: false }, (got) => { void chrome.runtime.lastError; ctxOn = !!(got && got.wordAi); });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === "sync" && ch.wordAi) ctxOn = !!ch.wordAi.newValue;
    });
  } catch (_e) { /* not in an extension page */ }
  function lineKey(line) {
    let h = 0;
    for (let i = 0; i < line.length; i++) h = (h * 31 + line.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36) + "." + line.length;
  }
  function readingFor(word, lang, line) {
    const T = globalThis.DS_TRANSLIT;
    if (!T || !T.needsReading(word)) return "";
    const off = T.romanize(word, lang);
    if (off) return off;
    const ctx = ctxOn && line && line.length <= 300 && CTX_LANGS.has(baseLang(lang)) ? String(line) : "";
    const k = baseLang(lang) + "|" + (ctx ? lineKey(ctx) + "|" : "") + word;
    if (remote.has(k)) return remote.get(k);
    if (word.length > 40 || /[\r\n]/.test(word)) return "";
    if (!asked.has(k)) {
      asked.add(k);
      const q = lang + "\u0001" + ctx;
      if (!askQueue.has(q)) askQueue.set(q, new Set());
      askQueue.get(q).add(word);
      clearTimeout(askTimer);
      askTimer = setTimeout(flushAsk, 60);
    }
    return "";
  }
  // Only an answer the worker actually gave is remembered. A word it did not
  // answer (an error, a worker asleep, a batch it could not split) is asked
  // again the next time it shows, up to ASK_TRIES times, instead of staying
  // without a reading for the life of the tab.
  const ASK_TRIES = 3;
  const tries = new Map();                  // "lang|word" -> failed asks
  function flushAsk() {
    for (const [q, set] of askQueue) {
      const cut = q.indexOf("\u0001");
      const lang = q.slice(0, cut), ctx = q.slice(cut + 1);
      const pre = baseLang(lang) + "|" + (ctx ? lineKey(ctx) + "|" : "");
      const all = Array.from(set);
      askQueue.delete(q);
      for (let i = 0; i < all.length; i += 30) {
        const words = all.slice(i, i + 30);   // the worker takes 40 at most
        try {
          chrome.runtime.sendMessage({ type: "romanize", words, lang, context: ctx }, (resp) => {
            void chrome.runtime.lastError;
            const got = (resp && resp.ok && resp.readings) || {};
            let any = false;
            for (const w of words) {
              const k = pre + w;
              if (Object.prototype.hasOwnProperty.call(got, w)) {
                const r = String(got[w] || "");
                remote.set(k, r);
                if (remote.size > 6000) {
                  // Forget the oldest reading AND that it was asked for, so a
                  // word met again later is asked again instead of staying bare.
                  const old = remote.keys().next().value;
                  remote.delete(old); asked.delete(old); tries.delete(old);
                }
                if (r) any = true;
              } else {
                const n = (tries.get(k) || 0) + 1;
                tries.set(k, n);
                if (n >= ASK_TRIES) remote.set(k, ""); else asked.delete(k);
              }
            }
            if (any) listeners.forEach((f) => { try { f(); } catch (_e) { /* ignore */ } });
          });
        } catch (_e) { /* extension context gone */ }
      }
    }
  }
  function clearReadings() {
    remote.clear();
    asked.clear();
    tries.clear();
    askQueue.clear();
    clearTimeout(askTimer);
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
  // Japanese: the segmenter cuts a verb or adjective between its kanji and
  // the kana that follow it (食|べ, 読|んで), and 食 alone reads "shoku".
  // A kanji-ending word takes the kana run after it, unless that run is a
  // particle on its own (は, を, に...).
  const JA_KANJI_END = /[\u3005\u3400-\u9fff\uf900-\ufaff]$/;
  const JA_HIRA = /^[\u3041-\u309f]+$/;
  const JA_PARTICLE = new Set(["は", "が", "を", "に", "で", "と", "も", "の", "へ", "や", "か", "ね", "よ", "な",
    "から", "まで", "より", "だけ", "しか", "ほど", "など", "って", "でも", "には", "では", "とは", "です", "だ"]);
  function jaMerge(segs) {
    const out = [];
    for (const seg of segs) {
      const prev = out[out.length - 1];
      if (prev && prev.word && seg.word && JA_KANJI_END.test(prev.text) && JA_HIRA.test(seg.text) &&
          !JA_PARTICLE.has(seg.text)) {
        prev.text += seg.text;
        continue;
      }
      out.push(Object.assign({}, seg));
    }
    return out;
  }
  function renderWords(el, text, mode, lang) {
    const frag = document.createDocumentFragment();
    let annotated = false;
    let segs = wordSegments(text, lang);
    if (baseLang(lang) === "ja") segs = jaMerge(segs);
    for (const seg of segs) {
      if (!seg.word) { frag.appendChild(document.createTextNode(seg.text)); continue; }
      const w = seg.text;
      const isKnown = known.has(keyOf(w));
      const span = document.createElement("span");
      span.className = "ytds-w" + (isKnown ? " ytds-known" : "") + (study.has(keyOf(w)) ? " ytds-study" : "");
      span.dataset.w = w;
      span.dataset.l = lang;
      const reading = mode !== "off" && (mode === "all" || !isKnown) ? readingFor(w, lang, text) : "";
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
  // Tone colours (opt-in, toneColors: off | pinyin | both): each syllable of
  // the pinyin, and with "both" each character too, in its tone's colour
  // (content.css .ytds-t1 to .ytds-t5), as Pleco and Hanping do.
  let toneColors = "off";
  try {
    chrome.storage.sync.get({ toneColors: "off" }, (got) => { void chrome.runtime.lastError; toneColors = (got && got.toneColors) || "off"; });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === "sync" && ch.toneColors) toneColors = ch.toneColors.newValue || "off";
    });
  } catch (_e) { /* not in an extension page */ }
  const TONE_MARKS = ["āēīōūǖĀĒĪŌŪǕ", "áéíóúǘÁÉÍÓÚǗ", "ǎěǐǒǔǚǍĚǏǑǓǙ", "àèìòùǜÀÈÌÒÙǛ"];
  function toneOf(syl) {
    const s = String(syl || "");
    for (let t = 0; t < 4; t++) for (const ch of s) if (TONE_MARKS[t].indexOf(ch) >= 0) return t + 1;
    const n = /([1-5])$/.exec(s);
    return n ? +n[1] : 5;
  }
  function toneSpans(parent, parts, syls) {
    parts.forEach((p, i) => {
      const sp = document.createElement("span");
      sp.className = "ytds-t" + toneOf(syls[i]);
      sp.textContent = p;
      parent.appendChild(sp);
    });
  }
  function render(el, text, mode, learnLang) {
    el.__dsRaw = text;
    // "off" turns the readings off, not the words: they stay words, so the
    // word card, phrase lookup and hover speech keep working.
    if (!mode || !text) { el.textContent = text; return false; }
    const lineLang = el.getAttribute("lang") || "";
    // Pinyin is for a reader learning Chinese. Learning Japanese or Spanish
    // with Chinese as the reader's own language, the Chinese translation line
    // stays plain, and a kanji-only Japanese line (大丈夫！) is Japanese.
    // Cantonese is not read in Mandarin pinyin: it goes the way of the other
    // languages (Jyutping from the AI model, or Google's reading).
    const learnZh = !learnLang || baseLang(learnLang) === "zh";
    const zh = learnZh && isChinese(el, text) && globalThis.pinyinPro;
    if (!zh) {
      if (learnLang && !learnZh && (sameLang(lineLang || learnLang, learnLang) ||
          (baseLang(learnLang) === "yue" && /^zh-(hk|mo)/i.test(lineLang)))) {
        // A line with no language of its own is only taken as the learning
        // language when its script can be: Chinese text is not Spanish.
        if (!lineLang && HAN.test(text) && !KANA_HANGUL.test(text) && !/^(ja|yue)$/.test(baseLang(learnLang))) {
          el.textContent = text;
          return false;
        }
        return renderWords(el, text, mode, baseLang(learnLang) === "yue" ? learnLang : (lineLang || learnLang));
      }
      el.textContent = text;
      return false;
    }
    const frag = document.createDocumentFragment();
    for (const tok of zhTokens(text)) {
      const w = tok.w;
      if (!tok.py) { frag.appendChild(document.createTextNode(w)); continue; }
      const isKnown = known.has(keyOf(w));
      const span = document.createElement("span");
      span.className = "ytds-w" + (isKnown ? " ytds-known" : "") + (study.has(keyOf(w)) ? " ytds-study" : "");
      span.dataset.w = w;
      // The reading in THIS sentence, syllables spaced (the word card uses it).
      const ctxPy = tok.py.join(" ");
      const wordPy = tok.py.join("");
      if (ctxPy) span.dataset.py = ctxPy;
      const chars = Array.from(w);
      const tones = toneColors !== "off" && tok.py.length === chars.length;
      if (mode !== "off" && (mode === "all" || !isKnown) && wordPy) {
        const ruby = document.createElement("ruby");
        if (tones && toneColors === "both") toneSpans(ruby, chars, tok.py);
        else ruby.appendChild(document.createTextNode(w));
        const rt = document.createElement("rt");
        if (tones) toneSpans(rt, tok.py, tok.py); else rt.textContent = wordPy;
        ruby.appendChild(rt);
        span.appendChild(ruby);
      } else if (tones && toneColors === "both") {
        toneSpans(span, chars, tok.py);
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
    clearReadings,
    setKnown,
    isStudy: (w) => study.has(keyOf(w)),
    setStudy,
    readingOf,
    wordPinyin,
    zhTokens,
    count: () => known.size,
    onChange: (f) => listeners.add(f),
  });
})();
