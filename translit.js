// translit.js: offline pronunciation (romanization) for the scripts that can
// be read letter by letter. Used over subtitle words (like pinyin for Chinese),
// in the word card and in the Word Thesaurus.
//
// romanize(word, lang) answers a Latin-letter reading, or "" when this file
// cannot read the word on its own: Chinese has pinyin.js, and Japanese kanji,
// Thai, Khmer, Lao, Burmese and unvowelled Arabic or Hebrew need a dictionary,
// so the service worker asks Google (or the AI model, if the reader chose one).
(() => {
  "use strict";
  if (globalThis.DS_TRANSLIT) return;

  const base = (lang) => String(lang || "").toLowerCase().split(/[-_]/)[0];

  // ---- Cyrillic ------------------------------------------------------------
  const CYR = {
    а: "a", б: "b", в: "v", г: "g", ґ: "g", д: "d", е: "e", ё: "yo", є: "ye", ж: "zh",
    з: "z", и: "i", і: "i", ї: "yi", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o",
    п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch",
    ш: "sh", щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
    ђ: "đ", ј: "j", љ: "lj", њ: "nj", ћ: "ć", џ: "dž", ў: "w", ә: "ä", ғ: "gh",
    қ: "q", ң: "ng", ө: "ö", ұ: "u", ү: "ü", һ: "h"
  };
  const CYR_LANG = {
    uk: { г: "h", и: "y", е: "e", х: "kh", щ: "shch" },
    bg: { щ: "sht", ъ: "a", ж: "zh" },
    sr: { ж: "ž", ч: "č", ш: "š", ц: "c", х: "h", й: "j" },
    mk: { ж: "ž", ч: "č", ш: "š", ц: "c", х: "h", ѓ: "gj", ќ: "kj", ѕ: "dz" },
    be: { г: "h", ў: "w", і: "i" }
  };
  function cyrillic(word, lang) {
    const over = CYR_LANG[lang] || {};
    let out = "";
    for (const ch of word) {
      const lo = ch.toLowerCase();
      const r = over[lo] != null ? over[lo] : CYR[lo];
      if (r == null) { out += ch; continue; }
      out += ch !== lo && r ? r[0].toUpperCase() + r.slice(1) : r;
    }
    return out;
  }

  // ---- Greek (ELOT 743, accents dropped) ----------------------------------
  const GR = {
    α: "a", β: "v", γ: "g", δ: "d", ε: "e", ζ: "z", η: "i", θ: "th", ι: "i", κ: "k",
    λ: "l", μ: "m", ν: "n", ξ: "x", ο: "o", π: "p", ρ: "r", σ: "s", ς: "s", τ: "t",
    υ: "y", φ: "f", χ: "ch", ψ: "ps", ω: "o"
  };
  function greek(word) {
    const w = word.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    let out = "";
    for (let i = 0; i < w.length; i++) {
      const c = w[i], n = w[i + 1];
      if ((c === "α" || c === "ε") && n === "υ") {
        const next = w[i + 2];
        const voiceless = next && "θκξπσςτφχψ".includes(next);
        out += (c === "α" ? "a" : "e") + (voiceless || !next ? "f" : "v"); i++; continue;
      }
      if (c === "ο" && n === "υ") { out += "ou"; i++; continue; }
      if (c === "γ" && (n === "γ" || n === "ξ" || n === "χ")) { out += "n"; continue; }
      if (c === "μ" && n === "π" && i === 0) { out += "b"; i++; continue; }
      if (c === "ν" && n === "τ" && i === 0) { out += "d"; i++; continue; }
      out += GR[c] != null ? GR[c] : c;
    }
    return word[0] && word[0] !== word[0].toLowerCase() ? out[0].toUpperCase() + out.slice(1) : out;
  }

  // ---- Korean (Revised Romanization, syllable by syllable) -----------------
  const KO_I = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
  const KO_V = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"];
  const KO_F = ["", "k", "k", "k", "n", "n", "n", "t", "l", "k", "m", "l", "l", "l", "p", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t"];
  function korean(word) {
    let out = "";
    const syl = [];
    for (const ch of word) {
      const c = ch.codePointAt(0) - 0xac00;
      if (c < 0 || c > 11171) { syl.push(null); out += ch; continue; }
      syl.push([Math.floor(c / 588), Math.floor((c % 588) / 28), c % 28]);
    }
    out = "";
    syl.forEach((s, i) => {
      if (!s) { out += [...word][i]; return; }
      const next = syl[i + 1];
      let fin = KO_F[s[2]];
      // A final consonant before a vowel-initial syllable is carried over.
      if (next && next[0] === 11 && s[2]) {
        const carry = { 1: "g", 4: "n", 7: "d", 8: "r", 16: "m", 17: "b", 19: "s", 21: "ng", 22: "j", 23: "ch", 24: "k", 25: "t", 26: "p", 27: "h" }[s[2]];
        if (carry != null) fin = carry;
      }
      out += KO_I[s[0]] + KO_V[s[1]] + fin;
    });
    return out;
  }

  // ---- Japanese kana (Hepburn); kanji are left to the dictionary ----------
  const KANA = {
    あ: "a", い: "i", う: "u", え: "e", お: "o", か: "ka", き: "ki", く: "ku", け: "ke", こ: "ko",
    さ: "sa", し: "shi", す: "su", せ: "se", そ: "so", た: "ta", ち: "chi", つ: "tsu", て: "te", と: "to",
    な: "na", に: "ni", ぬ: "nu", ね: "ne", の: "no", は: "ha", ひ: "hi", ふ: "fu", へ: "he", ほ: "ho",
    ま: "ma", み: "mi", む: "mu", め: "me", も: "mo", や: "ya", ゆ: "yu", よ: "yo",
    ら: "ra", り: "ri", る: "ru", れ: "re", ろ: "ro", わ: "wa", ゐ: "i", ゑ: "e", を: "o", ん: "n",
    が: "ga", ぎ: "gi", ぐ: "gu", げ: "ge", ご: "go", ざ: "za", じ: "ji", ず: "zu", ぜ: "ze", ぞ: "zo",
    だ: "da", ぢ: "ji", づ: "zu", で: "de", ど: "do", ば: "ba", び: "bi", ぶ: "bu", べ: "be", ぼ: "bo",
    ぱ: "pa", ぴ: "pi", ぷ: "pu", ぺ: "pe", ぽ: "po", ゔ: "vu",
    ぁ: "a", ぃ: "i", ぅ: "u", ぇ: "e", ぉ: "o", ゃ: "ya", ゅ: "yu", ょ: "yo", ゎ: "wa"
  };
  const SMALL_Y = { ゃ: "a", ゅ: "u", ょ: "o" };
  function kana(word) {
    // Katakana to hiragana first: same table.
    const h = Array.from(word, (ch) => {
      const c = ch.codePointAt(0);
      return c >= 0x30a1 && c <= 0x30f6 ? String.fromCodePoint(c - 0x60) : ch;
    });
    if (h.some((ch) => /[㐀-鿿]/.test(ch))) return "";      // kanji: ask the dictionary
    const particle = { "は": "wa", "へ": "e", "を": "o" }[h.join("")];
    if (particle) return particle;
    let out = "";
    for (let i = 0; i < h.length; i++) {
      const ch = h[i], n = h[i + 1];
      if (ch === "っ" || ch === "ッ") {
        const r = KANA[n] || "";
        out += r ? (r.startsWith("ch") ? "t" : r[0]) : "";
        continue;
      }
      if (ch === "ー") { const m = out.match(/[aeiou]$/); out += m ? m[0] : ""; continue; }
      if (ch === "ん") { out += /^[aiueoy]/.test(KANA[n] || "") ? "n'" : "n"; continue; }
      let r = KANA[ch];
      if (r == null) { out += ch; continue; }
      if (n && SMALL_Y[n] && /i$/.test(r) && r !== "i") {
        r = r === "shi" ? "sh" + SMALL_Y[n] : r === "chi" ? "ch" + SMALL_Y[n]
          : r === "ji" ? "j" + SMALL_Y[n] : r.slice(0, -1) + "y" + SMALL_Y[n];
        i++;
      }
      out += r;
    }
    return out;
  }

  // ---- Brahmic scripts: one table by offset inside each Unicode block ------
  // Devanagari, Bengali, Gurmukhi, Gujarati, Oriya, Tamil, Telugu, Kannada and
  // Malayalam share the ISCII layout, so one offset table reads them all.
  const BR_BLOCKS = [0x0900, 0x0980, 0x0a00, 0x0a80, 0x0b00, 0x0b80, 0x0c00, 0x0c80, 0x0d00];
  const BR_VOWEL = { 0x05: "a", 0x06: "ā", 0x07: "i", 0x08: "ī", 0x09: "u", 0x0a: "ū", 0x0b: "ṛ", 0x0e: "e", 0x0f: "e", 0x10: "ai", 0x12: "o", 0x13: "o", 0x14: "au" };
  const BR_SIGN = { 0x3e: "ā", 0x3f: "i", 0x40: "ī", 0x41: "u", 0x42: "ū", 0x43: "ṛ", 0x46: "e", 0x47: "e", 0x48: "ai", 0x4a: "o", 0x4b: "o", 0x4c: "au" };
  const BR_CONS = {
    0x15: "k", 0x16: "kh", 0x17: "g", 0x18: "gh", 0x19: "ṅ", 0x1a: "c", 0x1b: "ch", 0x1c: "j", 0x1d: "jh", 0x1e: "ñ",
    0x1f: "ṭ", 0x20: "ṭh", 0x21: "ḍ", 0x22: "ḍh", 0x23: "ṇ", 0x24: "t", 0x25: "th", 0x26: "d", 0x27: "dh", 0x28: "n", 0x29: "n",
    0x2a: "p", 0x2b: "ph", 0x2c: "b", 0x2d: "bh", 0x2e: "m", 0x2f: "y", 0x30: "r", 0x31: "r", 0x32: "l", 0x33: "ḷ", 0x34: "ḻ",
    0x35: "v", 0x36: "ś", 0x37: "ṣ", 0x38: "s", 0x39: "h", 0x58: "q", 0x59: "x", 0x5a: "ġ", 0x5b: "z", 0x5c: "ṛ", 0x5d: "ṛh", 0x5e: "f", 0x5f: "y"
  };
  function brahmic(word, lang) {
    let out = "";
    let pendingA = false;                       // a consonant still carrying its "a"
    const chars = [...word];
    for (let i = 0; i < chars.length; i++) {
      const cp = chars[i].codePointAt(0);
      const blk = BR_BLOCKS.find((b) => cp >= b && cp < b + 0x80);
      if (blk == null) { if (pendingA) { out += "a"; pendingA = false; } out += chars[i]; continue; }
      const off = cp - blk;
      if (BR_CONS[off] != null) {
        if (pendingA) out += "a";
        out += BR_CONS[off];
        pendingA = true;
      } else if (BR_SIGN[off] != null) {
        out += BR_SIGN[off]; pendingA = false;
      } else if (off === 0x4d) {                 // virama: no vowel
        pendingA = false;
      } else if (BR_VOWEL[off] != null) {
        if (pendingA) out += "a";
        out += BR_VOWEL[off]; pendingA = false;
      } else if (off === 0x02 || off === 0x01) {  // anusvara, candrabindu
        if (pendingA) { out += "a"; pendingA = false; }
        out += "ṁ";
      } else if (off === 0x03) {
        if (pendingA) { out += "a"; pendingA = false; }
        out += "ḥ";
      } else if (off === 0x3c) {                  // nukta
        continue;
      } else if (off >= 0x66 && off <= 0x6f) {
        if (pendingA) { out += "a"; pendingA = false; }
        out += String(off - 0x66);
      }
    }
    // Hindi and Marathi drop the inherent vowel at the end of a word.
    if (pendingA && !(lang === "hi" || lang === "mr" || lang === "ne" || lang === "pa" || lang === "gu")) out += "a";
    return out;
  }

  // ---- Arabic, Persian, Urdu: letters plus whatever vowel marks are written --
  const AR = {
    "ء": "ʼ", "آ": "ā", "أ": "ʼa", "ؤ": "ʼu", "إ": "ʼi", "ئ": "ʼi", "ا": "ā", "ب": "b", "ة": "a", "ت": "t",
    "ث": "th", "ج": "j", "ح": "ḥ", "خ": "kh", "د": "d", "ذ": "dh", "ر": "r", "ز": "z", "س": "s", "ش": "sh",
    "ص": "ṣ", "ض": "ḍ", "ط": "ṭ", "ظ": "ẓ", "ع": "ʻ", "غ": "gh", "ف": "f", "ق": "q", "ك": "k", "ل": "l",
    "م": "m", "ن": "n", "ه": "h", "و": "w", "ى": "ā", "ي": "y", "پ": "p", "چ": "ch", "ژ": "zh", "گ": "g",
    "ک": "k", "ی": "y", "ٹ": "ṭ", "ڈ": "ḍ", "ڑ": "ṛ", "ں": "n", "ہ": "h", "ھ": "h", "ے": "e", "ۃ": "a"
  };
  const AR_MARK = { "َ": "a", "ُ": "u", "ِ": "i", "ً": "an", "ٌ": "un", "ٍ": "in", "ْ": "", "ٰ": "ā" };
  function arabic(word) {
    const hasVowels = /[ً-ِٰ]/.test(word);
    if (!hasVowels) return "";                   // a consonant skeleton misleads: ask the dictionary
    let out = "";
    const chars = [...word];
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (ch === "ّ") { const m = out.match(/(kh|sh|th|dh|gh|[a-zʼʻḥṣḍṭẓ])$/i); out += m ? m[0] : ""; continue; }
      if (AR_MARK[ch] != null) { out += AR_MARK[ch]; continue; }
      if (ch === "ا" && /[aiu]$/.test(out)) { out = out.replace(/a$/, "") + "ā"; continue; }
      if (ch === "و" && /u$/.test(out) && !AR_MARK[chars[i + 1]]) { out = out.slice(0, -1) + "ū"; continue; }
      if (ch === "ي" && /i$/.test(out) && !AR_MARK[chars[i + 1]]) { out = out.slice(0, -1) + "ī"; continue; }
      out += AR[ch] != null ? AR[ch] : (/[؀-ۿ]/.test(ch) ? "" : ch);
    }
    return out.replace(/^ʼ/, "");
  }

  // ---- Hebrew: only when pointed (niqqud); plain text goes to the dictionary --
  const HE = {
    "א": "", "ב": "v", "ג": "g", "ד": "d", "ה": "h", "ו": "v", "ז": "z", "ח": "ḥ", "ט": "t", "י": "y",
    "כ": "kh", "ך": "kh", "ל": "l", "מ": "m", "ם": "m", "נ": "n", "ן": "n", "ס": "s", "ע": "", "פ": "f",
    "ף": "f", "צ": "ts", "ץ": "ts", "ק": "k", "ר": "r", "ש": "sh", "ת": "t"
  };
  const HE_DAGESH = { "ב": "b", "כ": "k", "פ": "p" };
  const HE_VOW = { "ְ": "e", "ֱ": "e", "ֲ": "a", "ֳ": "o", "ִ": "i", "ֵ": "e", "ֶ": "e", "ַ": "a", "ָ": "a", "ֹ": "o", "ֺ": "o", "ֻ": "u" };
  function hebrew(word) {
    if (!/[ְ-ּ]/.test(word)) return "";
    let out = "";
    const chars = [...word];
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (HE[ch] == null) {
        if (HE_VOW[ch] != null) out += HE_VOW[ch];
        continue;
      }
      const marks = [];
      let j = i + 1;
      while (j < chars.length && /[֑-ׇ]/.test(chars[j])) marks.push(chars[j++]);
      let c = HE[ch];
      if (marks.includes("ּ") && HE_DAGESH[ch]) c = HE_DAGESH[ch];
      if (ch === "ש" && marks.includes("ׂ")) c = "s";
      if (ch === "ו" && marks.includes("ֹ")) { out += "o"; i = j - 1; continue; }
      if (ch === "ו" && marks.includes("ּ") && marks.length === 1) { out += "u"; i = j - 1; continue; }
      out += c;
      for (const m of marks) if (HE_VOW[m] != null && !(m === "ְ" && j >= chars.length)) out += HE_VOW[m];
      i = j - 1;
    }
    return out;
  }

  // ---- Ethiopic (Amharic, Tigrinya): an abugida laid out in rows of eight ---
  const ETH_CONS = ["h", "l", "ḥ", "m", "ś", "r", "s", "sh", "q", "qw", "qh", "qhw", "b", "v", "t", "ch",
    "ḫ", "ḫw", "n", "ñ", "ʼ", "k", "kw", "kh", "khw", "w", "ʻ", "z", "zh", "y", "d", "dd", "j", "g", "gw", "gg",
    "ṭ", "ch'", "p'", "ts'", "ṡ", "f", "p"];
  const ETH_VOW = ["ä", "u", "i", "a", "e", "ə", "o", "wa"];
  function ethiopic(word) {
    let out = "";
    for (const ch of word) {
      const c = ch.codePointAt(0);
      if (c < 0x1200 || c > 0x135a) { out += ch; continue; }
      const row = Math.floor((c - 0x1200) / 8), col = (c - 0x1200) % 8;
      const cons = ETH_CONS[row];
      if (cons == null) continue;
      out += cons + (col === 5 ? "" : ETH_VOW[col]);    // 6th order is often silent
    }
    return out;
  }

  // ---- Georgian, Armenian: alphabets, one letter at a time ------------------
  const KA = "აbbგgდdეeვvზzთtიiკk'ლlმmნnოoპp'ჟzhრrსsტt'უuფpქkღghყq'შshჩchცtsძdzწts'ჭch'ხkhჯjჰh";
  const KA_MAP = {};
  KA.replace(/([ა-ჿ])([^ა-ჿ]+)/g, (_m, k, v) => { KA_MAP[k] = v; return ""; });
  KA_MAP["ა"] = "a";
  KA_MAP["ბ"] = "b";
  const HY = {
    ա: "a", բ: "b", գ: "g", դ: "d", ե: "e", զ: "z", է: "ē", ը: "ə", թ: "tʻ", ժ: "zh", ի: "i", լ: "l", խ: "kh",
    ծ: "ts", կ: "k", հ: "h", ձ: "dz", ղ: "gh", ճ: "ch", մ: "m", յ: "y", ն: "n", շ: "sh", ո: "o", չ: "chʻ",
    պ: "p", ջ: "j", ռ: "ṙ", ս: "s", վ: "v", տ: "t", ր: "r", ց: "tsʻ", ւ: "w", փ: "pʻ", ք: "kʻ", օ: "ō", ֆ: "f", և: "ev"
  };
  function table(word, map) {
    let out = "";
    for (const ch of word) { const lo = ch.toLowerCase(); out += map[lo] != null ? map[lo] : ch; }
    return out.replace(/ow/g, "u");
  }

  function scriptOf(word) {
    if (/[㐀-鿿]/.test(word) && !/[぀-ヿ]/.test(word)) return "han";
    if (/[぀-ヿ]/.test(word)) return "kana";
    if (/[가-힣]/.test(word)) return "hangul";
    if (/[Ѐ-ӿ]/.test(word)) return "cyrillic";
    if (/[Ͱ-Ͽἀ-῿]/.test(word)) return "greek";
    if (/[֐-׿]/.test(word)) return "hebrew";
    if (/[؀-ۿݐ-ݿ]/.test(word)) return "arabic";
    if (/[ऀ-ൿ]/.test(word)) return "brahmic";
    if (/[ሀ-፿]/.test(word)) return "ethiopic";
    if (/[Ⴀ-ჿ]/.test(word)) return "georgian";
    if (/[԰-֏]/.test(word)) return "armenian";
    if (/[฀-๿]/.test(word)) return "thai";
    if (/[ក-៿]/.test(word)) return "khmer";
    if (/[຀-໿]/.test(word)) return "lao";
    if (/[က-႟]/.test(word)) return "myanmar";
    if (/[A-Za-zÀ-ɏ]/.test(word)) return "latin";
    return "";
  }

  // "" means: read it some other way (Chinese: pinyin.js; the rest: the
  // dictionary service in the worker).
  function romanize(word, lang) {
    const l = base(lang);
    switch (scriptOf(word)) {
      case "cyrillic": return cyrillic(word, l);
      case "greek": return greek(word);
      case "hangul": return korean(word);
      case "kana": return kana(word);
      case "brahmic": return brahmic(word, l);
      case "arabic": return arabic(word);
      case "hebrew": return hebrew(word);
      case "ethiopic": return ethiopic(word);
      case "georgian": return table(word, KA_MAP);
      case "armenian": return table(word, HY);
      default: return "";
    }
  }

  // Does this script need a reading at all? Latin-letter languages do not.
  function needsReading(word) {
    const s = scriptOf(word);
    return !!s && s !== "latin";
  }

  // Right-to-left languages (for the subtitle line's direction).
  const RTL = new Set(["ar", "iw", "he", "fa", "ur", "yi", "ug", "ps", "ckb", "sd", "dv"]);

  globalThis.DS_TRANSLIT = Object.freeze({
    romanize, needsReading, scriptOf,
    isRtl: (lang) => RTL.has(base(lang))
  });
})();
