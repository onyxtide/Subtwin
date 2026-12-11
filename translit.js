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
    қ: "q", ң: "ng", ө: "ö", ұ: "u", ү: "ü", һ: "h",
    ӣ: "ī", ӯ: "ū", ҳ: "h", ҷ: "j", ҙ: "dh", ҫ: "th", ӑ: "ă", ӗ: "ĕ", ӳ: "ű"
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
    // Letters with their marks kept apart: a diaeresis (ϊ, ϋ) or an accent on
    // the FIRST vowel (άυλος) means two vowels, not a diphthong.
    const L = [];
    for (const ch of word.normalize("NFD").toLowerCase()) {
      if (/[\u0300-\u036f]/.test(ch)) {
        if (!L.length) continue;
        if (ch === "\u0308") L[L.length - 1].dia = true;
        else if (ch === "\u0301" || ch === "\u0300" || ch === "\u0342") L[L.length - 1].acc = true;
        continue;
      }
      L.push({ c: ch, acc: false, dia: false });
    }
    const pair = (i) => L[i + 1] && !L[i].acc && !L[i + 1].dia;
    let out = "";
    for (let i = 0; i < L.length; i++) {
      const c = L[i].c, n = L[i + 1] ? L[i + 1].c : "";
      if ((c === "α" || c === "ε" || c === "η") && n === "υ" && pair(i)) {
        const next = L[i + 2] ? L[i + 2].c : "";
        const voiceless = next && "θκξπσςτφχψ".includes(next);
        out += { α: "a", ε: "e", η: "i" }[c] + (voiceless || !next ? "f" : "v"); i++; continue;
      }
      if (c === "ο" && n === "υ" && pair(i)) { out += "ou"; i++; continue; }
      if (c === "γ" && (n === "γ" || n === "ξ" || n === "χ")) { out += "n"; continue; }
      if (c === "μ" && n === "π" && i === 0) { out += "b"; i++; continue; }
      if (c === "ν" && n === "τ" && i === 0) { out += "d"; i++; continue; }
      out += GR[c] != null ? GR[c] : c;
    }
    if (!out) return out;
    return word[0] && word[0] !== word[0].toLowerCase() ? out[0].toUpperCase() + out.slice(1) : out;
  }

  // ---- Korean (Revised Romanization, syllable by syllable) -----------------
  const KO_I = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
  const KO_V = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"];
  const KO_F = ["", "k", "k", "k", "n", "n", "n", "t", "l", "k", "m", "l", "l", "l", "p", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t"];
  // Revised Romanization writes what is said, so the sound changes between
  // syllables are applied: a final consonant moves onto a following vowel
  // (있어 isseo, 읽어 ilgeo), ㅎ goes silent before a vowel (좋아 joa) and
  // aspirates ㄱㄷㅈ (어떻게 eotteoke), ㄷ/ㅌ before 이 palatalize (같이 gachi),
  // stops before ㄴ/ㅁ nasalize (합니다 hamnida, 먹는 meongneun) and ㄴ/ㄹ
  // meet as ll (신라 silla, 몰라 molla).
  const KO_K = new Set([1, 2, 3, 9, 24]);              // codas said as k
  const KO_T = new Set([7, 19, 20, 22, 23, 25, 27]);   // ... as t
  const KO_P = new Set([14, 17, 18, 26]);              // ... as p
  const KO_VOWEL_CARRY = {
    1: ["", "g"], 2: ["", "kk"], 3: ["k", "s"], 4: ["", "n"], 5: ["n", "j"], 6: ["", "n"], 8: ["", "r"],
    9: ["l", "g"], 10: ["l", "m"], 11: ["l", "b"], 12: ["l", "s"], 13: ["l", "t"], 14: ["l", "p"], 15: ["", "r"],
    16: ["", "m"], 17: ["", "b"], 18: ["p", "s"], 19: ["", "s"], 20: ["", "ss"], 22: ["", "j"], 23: ["", "ch"],
    24: ["", "k"], 26: ["", "p"], 27: ["", ""]
  };
  function koJoin(F, I, V) {
    // -> [this syllable's coda, next syllable's initial], or null for the default
    if (!F) return null;
    if (I === 11) {                                     // next starts with a vowel
      if (F === 21) return null;
      if (F === 7) return ["", V === 20 ? "j" : "d"];
      if (F === 25) return ["", V === 20 ? "ch" : "t"];
      return KO_VOWEL_CARRY[F] || null;
    }
    const H = F === 27 || F === 6 || F === 15;          // ㅎ, ㄶ, ㅀ
    const rest = F === 6 ? "n" : F === 15 ? "l" : "";
    if (H) {
      if (I === 0) return [rest, "k"];
      if (I === 3) return [rest, "t"];
      if (I === 12) return [rest, "ch"];
      if (I === 9) return [rest, "ss"];
      if (I === 2) return F === 15 ? ["l", "l"] : ["n", "n"];
    }
    if (I === 18) {                                     // ㅎ after a stop aspirates it
      const asp = { 1: "k", 7: "t", 17: "p", 22: "ch", 9: "k", 11: "p", 5: "ch" }[F];
      if (asp) return [F === 9 || F === 11 ? "l" : F === 5 ? "n" : "", asp];
    }
    if (I === 2 || I === 6) {                           // ㄴ, ㅁ
      if (F === 8 || F === 11 || F === 12 || F === 13 || F === 15) return I === 2 ? ["l", "l"] : null;
      if (KO_K.has(F)) return ["ng", null];
      if (KO_T.has(F)) return ["n", null];
      if (KO_P.has(F)) return ["m", null];
    }
    if (I === 5) {                                      // ㄹ
      if (F === 4 || F === 8) return ["l", "l"];
      if (F === 16) return ["m", "n"];
      if (F === 21) return ["ng", "n"];
      if (KO_K.has(F)) return ["ng", "n"];
      if (KO_P.has(F)) return ["m", "n"];
      if (KO_T.has(F)) return ["n", "n"];
    }
    return null;
  }
  function korean(word) {
    const syl = [];
    for (const ch of word) {
      const c = ch.codePointAt(0) - 0xac00;
      if (c < 0 || c > 11171) { syl.push(ch); continue; }
      const s = [Math.floor(c / 588), Math.floor((c % 588) / 28), c % 28];
      syl.push({ I: s[0], V: s[1], F: s[2], ini: KO_I[s[0]], fin: KO_F[s[2]] });
    }
    for (let i = 0; i + 1 < syl.length; i++) {
      const a = syl[i], b = syl[i + 1];
      if (typeof a === "string" || typeof b === "string") continue;
      const j = koJoin(a.F, b.I, b.V);
      if (!j) continue;
      a.fin = j[0];
      if (j[1] != null) b.ini = j[1];
    }
    return syl.map((s) => (typeof s === "string" ? s : s.ini + KO_V[s.V] + s.fin)).join("");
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
    ぁ: "a", ぃ: "i", ぅ: "u", ぇ: "e", ぉ: "o", ゃ: "ya", ゅ: "yu", ょ: "yo", ゎ: "wa", ゖ: "ka", ゕ: "ka"
  };
  const SMALL_V = { ぁ: "a", ぃ: "i", ぅ: "u", ぇ: "e", ぉ: "o" };
  // Words where は is the particle wa (greetings and particle pairs).
  const KANA_WA = { こんにちは: "konnichiwa", こんばんは: "konbanwa", では: "dewa", には: "niwa", とは: "towa",
    からは: "karawa", までは: "madewa", でわ: "dewa", ではない: "dewanai", じゃあね: "jaane" };
  const KANJI = /[\u3005\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{3134f}]/u;
  const SMALL_Y = { ゃ: "a", ゅ: "u", ょ: "o" };
  function kana(word) {
    // Katakana to hiragana first: same table.
    const h = Array.from(word, (ch) => {
      const c = ch.codePointAt(0);
      return c >= 0x30a1 && c <= 0x30f6 ? String.fromCodePoint(c - 0x60) : ch;
    });
    if (h.some((ch) => KANJI.test(ch))) return "";      // kanji: ask the dictionary
    const particle = { "は": "wa", "へ": "e", "を": "o" }[h.join("")];
    if (particle) return particle;
    if (KANA_WA[h.join("")]) return KANA_WA[h.join("")];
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
      // Loanword pairs with a small vowel: ファ fa, ティ ti, ディ di, ウィ wi,
      // シェ she, ジェ je, チェ che, ツァ tsa, トゥ tu, イェ ye.
      if (n && SMALL_V[n] && !SMALL_V[ch]) {
        const v = SMALL_V[n];
        let st = null;
        if ((r === "te" || r === "de") && v === "i") st = r[0];
        else if ((r === "to" || r === "do") && v === "u") st = r[0];
        else if (r === "u") st = "w";
        else if (r === "i" && v === "e") st = "y";
        else if (r === "fu" || r === "vu" || r === "tsu") st = r.slice(0, -1);
        else if (r === "shi" || r === "ji" || r === "chi") st = r.slice(0, -1);
        else if (r === "ku" || r === "gu") st = r[0] + "w";
        if (st != null) { out += st + v; i++; continue; }
      }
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
  const BR_VOWEL = { 0x05: "a", 0x06: "ā", 0x07: "i", 0x08: "ī", 0x09: "u", 0x0a: "ū", 0x0b: "ṛ", 0x0d: "ê", 0x0e: "e", 0x0f: "e", 0x10: "ai", 0x11: "ô", 0x12: "o", 0x13: "o", 0x14: "au" };
  const BR_SIGN = { 0x3e: "ā", 0x3f: "i", 0x40: "ī", 0x41: "u", 0x42: "ū", 0x43: "ṛ", 0x45: "ê", 0x46: "e", 0x47: "e", 0x48: "ai", 0x49: "ô", 0x4a: "o", 0x4b: "o", 0x4c: "au" };
  // Tamil, Telugu, Kannada, Malayalam tell short e/o from long ē/ō.
  const BR_DRAVIDIAN = new Set([0x0b80, 0x0c00, 0x0c80, 0x0d00]);
  const BR_LONG = { 0x0f: "ē", 0x13: "ō", 0x47: "ē", 0x4b: "ō" };
  // A nukta under a consonant makes another sound (ज़ z, फ़ f, ड़ ṛ).
  const BR_NUKTA = { k: "q", kh: "x", g: "ġ", j: "z", "ḍ": "ṛ", "ḍh": "ṛh", ph: "f", y: "y" };
  // Malayalam chillu letters: a consonant with no vowel at all.
  const ML_CHILLU = { 0x54: "m", 0x55: "y", 0x56: "ḻ", 0x7a: "ṇ", 0x7b: "n", 0x7c: "r", 0x7d: "l", 0x7e: "ḷ", 0x7f: "k" };
  const BR_CONS = {
    0x15: "k", 0x16: "kh", 0x17: "g", 0x18: "gh", 0x19: "ṅ", 0x1a: "c", 0x1b: "ch", 0x1c: "j", 0x1d: "jh", 0x1e: "ñ",
    0x1f: "ṭ", 0x20: "ṭh", 0x21: "ḍ", 0x22: "ḍh", 0x23: "ṇ", 0x24: "t", 0x25: "th", 0x26: "d", 0x27: "dh", 0x28: "n", 0x29: "n",
    0x2a: "p", 0x2b: "ph", 0x2c: "b", 0x2d: "bh", 0x2e: "m", 0x2f: "y", 0x30: "r", 0x31: "r", 0x32: "l", 0x33: "ḷ", 0x34: "ḻ",
    0x35: "v", 0x36: "ś", 0x37: "ṣ", 0x38: "s", 0x39: "h", 0x58: "q", 0x59: "x", 0x5a: "ġ", 0x5b: "z", 0x5c: "ṛ", 0x5d: "ṛh", 0x5e: "f", 0x5f: "y"
  };
  function brahmic(word, lang) {
    let out = "";
    let pendingA = false;                       // a consonant still carrying its "a"
    let lastCons = "";                          // the consonant just written
    let double = false;                         // Gurmukhi addak: double the next consonant
    const chars = [...word];
    for (let i = 0; i < chars.length; i++) {
      const cp = chars[i].codePointAt(0);
      const blk = BR_BLOCKS.find((b) => cp >= b && cp < b + 0x80);
      if (blk == null) { if (pendingA) { out += "a"; pendingA = false; } out += chars[i]; continue; }
      const off = cp - blk;
      const dra = BR_DRAVIDIAN.has(blk);
      if (blk === 0x0d00 && ML_CHILLU[off] != null) {
        if (pendingA) out += "a";
        out += ML_CHILLU[off]; pendingA = false; lastCons = "";
      } else if (blk === 0x0980 && off === 0x4e) {  // Bengali khanda ta
        if (pendingA) out += "a";
        out += "t"; pendingA = false; lastCons = "";
      } else if (blk === 0x0a00 && off === 0x70) {  // Gurmukhi tippi: nasal
        if (pendingA) { out += "a"; pendingA = false; }
        out += "ṁ";
      } else if (blk === 0x0a00 && off === 0x71) {  // Gurmukhi addak
        if (pendingA) { out += "a"; pendingA = false; }
        double = true;
      } else if (BR_CONS[off] != null) {
        if (pendingA) out += "a";
        lastCons = BR_CONS[off];
        if (double) { out += lastCons[0]; double = false; }
        out += lastCons;
        pendingA = true;
      } else if (BR_SIGN[off] != null) {
        out += (dra && BR_LONG[off]) || BR_SIGN[off]; pendingA = false;
      } else if (off === 0x4d) {                 // virama: no vowel
        pendingA = false;
      } else if (BR_VOWEL[off] != null) {
        if (pendingA) out += "a";
        out += (dra && BR_LONG[off]) || BR_VOWEL[off]; pendingA = false;
      } else if (off === 0x02 || off === 0x01) {  // anusvara, candrabindu
        if (pendingA) { out += "a"; pendingA = false; }
        out += "ṁ";
      } else if (off === 0x03) {
        if (pendingA) { out += "a"; pendingA = false; }
        out += "ḥ";
      } else if (off === 0x3c) {                  // nukta: changes the consonant before it
        if (lastCons && BR_NUKTA[lastCons] != null && out.endsWith(lastCons)) {
          out = out.slice(0, out.length - lastCons.length) + BR_NUKTA[lastCons];
          lastCons = BR_NUKTA[lastCons];
        }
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
  // Offline only for a word that is really vocalized: at least half of its
  // consonants carry a short vowel or sukun. One tanwin (شكراً, جداً) leaves
  // the rest a consonant skeleton, which misleads: ask the dictionary.
  const AR_CONS = /[بتثجحخدذرزسشصضطظعغفقكلمنهپچژگکٹڈڑ]/g;
  function arabic(word) {
    const cons = (word.match(AR_CONS) || []).length;
    const marks = (word.match(/[\u064e\u064f\u0650\u0652]/g) || []).length;
    if (!marks || marks * 2 < cons) return "";
    let out = "";
    const chars = [...word];
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (ch === "ّ") { const m = out.match(/(kh|sh|th|dh|gh|[a-zʼʻḥṣḍṭẓ])$/i); out += m ? m[0] : ""; continue; }
      if (AR_MARK[ch] != null) {
        out += AR_MARK[ch];
        // ـًا / ـًى: the alif after a tanwin fatha only carries it, as in ـاً.
        if (ch === "ً" && (chars[i + 1] === "ا" || chars[i + 1] === "ى")) i++;
        continue;
      }
      // ـاً (مرحباً): the alif is the seat of the tanwin, not a long ā.
      if ((ch === "ا" || ch === "ى") && chars[i + 1] === "ً") continue;
      // ـةٌ / ـةً / ـةٍ: ta marbuta is pronounced t before a case ending.
      if ((ch === "ة" || ch === "ۃ") && /[\u064b-\u064f\u0650]/.test(chars[i + 1] || "")) { out += "t"; continue; }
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
    // Pointed text only: vowel points (not a lone dagesh or shin dot) on at
    // least half of the letters; otherwise the dictionary reads it.
    const letters = (word.match(/[\u05d0-\u05ea]/g) || []).length;
    const vowels = (word.match(/[\u05b0-\u05bb\u05c7]/g) || []).length;
    if (!vowels || vowels * 2 < letters) return "";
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
  // The laryngeals (ሀ ሐ ኀ አ ዐ) say "a" in the first order, not "ä".
  const ETH_LARYNGEAL = new Set([0, 2, 16, 20, 26]);
  function ethiopic(word) {
    let out = "";
    const chars = [...word];
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i].codePointAt(0);
      if (c < 0x1200 || c > 0x135a) { out += chars[i]; continue; }
      const row = Math.floor((c - 0x1200) / 8), col = (c - 0x1200) % 8;
      const cons = ETH_CONS[row];
      if (cons == null) continue;
      let v = ETH_VOW[col];
      if (col === 0 && ETH_LARYNGEAL.has(row)) v = "a";
      // The 6th order is a consonant with or without a short ə: silent at
      // the end of a word and after a vowel, said between two consonants.
      if (col === 5) v = (i === chars.length - 1 || /[aeiouäə]$/.test(out)) ? "" : "ə";
      out += cons + v;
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
  function armenian(word) {
    const w = word.toLowerCase();
    let out = table(w, HY);
    // A word that starts with ե says ye, with ո before a consonant vo.
    if (w[0] === "ե") out = "y" + out;
    else if (w[0] === "ո" && w[1] && w[1] !== "ւ") out = "v" + out;
    return word[0] !== w[0] && out ? out[0].toUpperCase() + out.slice(1) : out;
  }
  function table(word, map) {
    let out = "";
    for (const ch of word) { const lo = ch.toLowerCase(); out += map[lo] != null ? map[lo] : ch; }
    return out.replace(/ow/g, "u");
  }

  function scriptOf(word) {
    if (/[\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{3134f}]/u.test(word) && !/[぀-ヿ]/.test(word)) return "han";
    if (/[぀-ヿ]/.test(word)) return "kana";
    if (/[가-힣]/.test(word)) return "hangul";
    if (/[Ѐ-ӿ]/.test(word)) return "cyrillic";
    if (/[Ͱ-Ͽἀ-῿]/.test(word)) return "greek";
    if (/[֐-׿]/.test(word)) return "hebrew";
    if (/[؀-ۿݐ-ݿ]/.test(word)) return "arabic";
    if (/[ऀ-ൿ]/.test(word)) return "brahmic";
    if (/[ሀ-፿]/.test(word)) return "ethiopic";
    if (/[Ⴀ-ჿ\u1c90-\u1cbf]/.test(word)) return "georgian";
    if (/[\u0d80-\u0dff]/.test(word)) return "sinhala";
    if (/[\u0f00-\u0fff]/.test(word)) return "tibetan";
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
      case "hebrew": return l === "yi" ? "" : hebrew(word);   // Yiddish spells its vowels: the dictionary reads it
      case "ethiopic": return ethiopic(word);
      case "georgian": return table(word.replace(/[\u1c90-\u1cbf]/g, (c) => String.fromCodePoint(c.codePointAt(0) - 0x1c90 + 0x10d0)), KA_MAP);
      case "armenian": return armenian(word);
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
