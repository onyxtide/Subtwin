package app.subtwin

import java.text.Normalizer
import java.util.Locale

/**
 * Offline pronunciation (romanization) for the scripts that can be read letter by
 * letter, word by word, like pinyin for Chinese. A port of the extension's translit.js
 * (same rules, same tests).
 *
 * [romanize] answers a Latin-letter reading, or "" when a word cannot be read on its
 * own: Chinese has [ZhDict], and Japanese kanji, Thai, Khmer, Lao, Burmese and
 * unvowelled Arabic or Hebrew need a dictionary, so the app asks Google for the line.
 */
object Translit {
    private fun base(lang: String) = lang.lowercase(Locale.ROOT).split('-', '_')[0]

    /** Code points of [s] as strings, the same as JavaScript's `for (const ch of s)`. */
    private fun chars(s: String): List<String> {
        val out = ArrayList<String>(s.length)
        var i = 0
        while (i < s.length) {
            val n = Character.charCount(s.codePointAt(i))
            out.add(s.substring(i, i + n))
            i += n
        }
        return out
    }

    private fun lower(s: String) = s.lowercase(Locale.ROOT)

    private fun cap(s: String) = if (s.isEmpty()) s else s.substring(0, 1).uppercase(Locale.ROOT) + s.substring(1)

    // ---- Cyrillic ----------------------------------------------------------
    private val CYR = mapOf(
        "а" to "a", "б" to "b", "в" to "v", "г" to "g", "ґ" to "g", "д" to "d", "е" to "e", "ё" to "yo", "є" to "ye", "ж" to "zh",
        "з" to "z", "и" to "i", "і" to "i", "ї" to "yi", "й" to "y", "к" to "k", "л" to "l", "м" to "m", "н" to "n", "о" to "o",
        "п" to "p", "р" to "r", "с" to "s", "т" to "t", "у" to "u", "ф" to "f", "х" to "kh", "ц" to "ts", "ч" to "ch",
        "ш" to "sh", "щ" to "shch", "ъ" to "", "ы" to "y", "ь" to "", "э" to "e", "ю" to "yu", "я" to "ya",
        "ђ" to "đ", "ј" to "j", "љ" to "lj", "њ" to "nj", "ћ" to "ć", "џ" to "dž", "ў" to "w", "ә" to "ä", "ғ" to "gh",
        "қ" to "q", "ң" to "ng", "ө" to "ö", "ұ" to "u", "ү" to "ü", "һ" to "h",
        "ӣ" to "ī", "ӯ" to "ū", "ҳ" to "h", "ҷ" to "j", "ҙ" to "dh", "ҫ" to "th", "ӑ" to "ă", "ӗ" to "ĕ", "ӳ" to "ű",
    )
    private val CYR_LANG = mapOf(
        "uk" to mapOf("г" to "h", "и" to "y", "е" to "e", "х" to "kh", "щ" to "shch"),
        "bg" to mapOf("щ" to "sht", "ъ" to "a", "ж" to "zh"),
        "sr" to mapOf("ж" to "ž", "ч" to "č", "ш" to "š", "ц" to "c", "х" to "h", "й" to "j"),
        "mk" to mapOf("ж" to "ž", "ч" to "č", "ш" to "š", "ц" to "c", "х" to "h", "ѓ" to "gj", "ќ" to "kj", "ѕ" to "dz"),
        "be" to mapOf("г" to "h", "ў" to "w", "і" to "i"),
    )

    private fun cyrillic(word: String, lang: String): String {
        val over = CYR_LANG[lang] ?: emptyMap()
        val sb = StringBuilder()
        for (ch in chars(word)) {
            val lo = lower(ch)
            val r = over[lo] ?: CYR[lo]
            if (r == null) {
                sb.append(ch)
                continue
            }
            sb.append(if (ch != lo && r.isNotEmpty()) cap(r) else r)
        }
        return sb.toString()
    }

    // ---- Greek (ELOT 743, accents dropped) ---------------------------------
    private val GR = mapOf(
        "α" to "a", "β" to "v", "γ" to "g", "δ" to "d", "ε" to "e", "ζ" to "z", "η" to "i", "θ" to "th", "ι" to "i", "κ" to "k",
        "λ" to "l", "μ" to "m", "ν" to "n", "ξ" to "x", "ο" to "o", "π" to "p", "ρ" to "r", "σ" to "s", "ς" to "s", "τ" to "t",
        "υ" to "y", "φ" to "f", "χ" to "ch", "ψ" to "ps", "ω" to "o",
    )

    private class GL(val c: String) {
        var acc = false
        var dia = false
    }

    private fun greek(word: String): String {
        // Letters with their marks kept apart: a diaeresis (ϊ, ϋ) or an accent on
        // the FIRST vowel (άυλος) means two vowels, not a diphthong.
        val l = ArrayList<GL>()
        for (ch in chars(lower(Normalizer.normalize(word, Normalizer.Form.NFD)))) {
            val cp = ch.codePointAt(0)
            if (cp in 0x300..0x36f) {
                if (l.isEmpty()) continue
                when (cp) {
                    0x308 -> l.last().dia = true
                    0x301, 0x300, 0x342 -> l.last().acc = true
                }
                continue
            }
            l.add(GL(ch))
        }
        fun pair(i: Int) = i + 1 < l.size && !l[i].acc && !l[i + 1].dia
        val out = StringBuilder()
        var i = 0
        while (i < l.size) {
            val c = l[i].c
            val n = l.getOrNull(i + 1)?.c ?: ""
            if ((c == "α" || c == "ε" || c == "η") && n == "υ" && pair(i)) {
                val next = l.getOrNull(i + 2)?.c ?: ""
                val voiceless = next.isNotEmpty() && "θκξπσςτφχψ".contains(next)
                out.append(mapOf("α" to "a", "ε" to "e", "η" to "i")[c]).append(if (voiceless || next.isEmpty()) "f" else "v")
                i += 2
                continue
            }
            if (c == "ο" && n == "υ" && pair(i)) {
                out.append("ou"); i += 2; continue
            }
            if (c == "γ" && (n == "γ" || n == "ξ" || n == "χ")) {
                out.append("n"); i++; continue
            }
            if (c == "μ" && n == "π" && i == 0) {
                out.append("b"); i += 2; continue
            }
            if (c == "ν" && n == "τ" && i == 0) {
                out.append("d"); i += 2; continue
            }
            out.append(GR[c] ?: c)
            i++
        }
        val s = out.toString()
        if (s.isEmpty()) return s
        val first = chars(word).first()
        return if (first != lower(first)) cap(s) else s
    }

    // ---- Korean (Revised Romanization, syllable by syllable) ---------------
    private val KO_I = arrayOf("g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h")
    private val KO_V = arrayOf(
        "a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i",
    )
    private val KO_F = arrayOf(
        "", "k", "k", "k", "n", "n", "n", "t", "l", "k", "m", "l", "l", "l", "p", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t",
    )
    // Revised Romanization writes what is said, so the sound changes between
    // syllables are applied (있어 isseo, 좋아 joa, 어떻게 eotteoke, 같이 gachi,
    // 합니다 hamnida, 신라 silla).
    private val KO_K = setOf(1, 2, 3, 9, 24)
    private val KO_T = setOf(7, 19, 20, 22, 23, 25, 27)
    private val KO_P = setOf(14, 17, 18, 26)
    private val KO_VOWEL_CARRY = mapOf(
        1 to ("" to "g"), 2 to ("" to "kk"), 3 to ("k" to "s"), 4 to ("" to "n"), 5 to ("n" to "j"), 6 to ("" to "n"), 8 to ("" to "r"),
        9 to ("l" to "g"), 10 to ("l" to "m"), 11 to ("l" to "b"), 12 to ("l" to "s"), 13 to ("l" to "t"), 14 to ("l" to "p"), 15 to ("" to "r"),
        16 to ("" to "m"), 17 to ("" to "b"), 18 to ("p" to "s"), 19 to ("" to "s"), 20 to ("" to "ss"), 22 to ("" to "j"), 23 to ("" to "ch"),
        24 to ("" to "k"), 26 to ("" to "p"), 27 to ("" to ""),
    )

    /** -> (this syllable's coda, next syllable's initial or null to keep it), or null for no change. */
    private fun koJoin(f: Int, ini: Int, v: Int): kotlin.Pair<String, String?>? {
        if (f == 0) return null
        if (ini == 11) { // next starts with a vowel
            if (f == 21) return null
            if (f == 7) return "" to (if (v == 20) "j" else "d")
            if (f == 25) return "" to (if (v == 20) "ch" else "t")
            return KO_VOWEL_CARRY[f]
        }
        val h = f == 27 || f == 6 || f == 15 // ㅎ, ㄶ, ㅀ
        val rest = if (f == 6) "n" else if (f == 15) "l" else ""
        if (h) {
            when (ini) {
                0 -> return rest to "k"
                3 -> return rest to "t"
                12 -> return rest to "ch"
                9 -> return rest to "ss"
                2 -> return if (f == 15) "l" to "l" else "n" to "n"
            }
        }
        if (ini == 18) { // ㅎ after a stop aspirates it
            val asp = mapOf(1 to "k", 7 to "t", 17 to "p", 22 to "ch", 9 to "k", 11 to "p", 5 to "ch")[f]
            if (asp != null) return (if (f == 9 || f == 11) "l" else if (f == 5) "n" else "") to asp
        }
        if (ini == 2 || ini == 6) { // ㄴ, ㅁ
            if (f == 8 || f == 11 || f == 12 || f == 13 || f == 15) return if (ini == 2) "l" to "l" else null
            if (f in KO_K) return "ng" to null
            if (f in KO_T) return "n" to null
            if (f in KO_P) return "m" to null
        }
        if (ini == 5) { // ㄹ
            if (f == 4 || f == 8) return "l" to "l"
            if (f == 16) return "m" to "n"
            if (f == 21) return "ng" to "n"
            if (f in KO_K) return "ng" to "n"
            if (f in KO_P) return "m" to "n"
            if (f in KO_T) return "n" to "n"
        }
        return null
    }

    private class Syl(val i: Int, val v: Int, val f: Int, var ini: String, var fin: String)

    private fun korean(word: String): String {
        val syl = ArrayList<Any>()
        for (ch in chars(word)) {
            val c = ch.codePointAt(0) - 0xac00
            if (c < 0 || c > 11171) {
                syl.add(ch); continue
            }
            val i = c / 588
            val v = (c % 588) / 28
            val f = c % 28
            syl.add(Syl(i, v, f, KO_I[i], KO_F[f]))
        }
        for (k in 0 until syl.size - 1) {
            val a = syl[k] as? Syl ?: continue
            val b = syl[k + 1] as? Syl ?: continue
            val j = koJoin(a.f, b.i, b.v) ?: continue
            a.fin = j.first
            j.second?.let { b.ini = it }
        }
        return syl.joinToString("") { if (it is Syl) it.ini + KO_V[it.v] + it.fin else it as String }
    }

    // ---- Japanese kana (Hepburn); kanji are left to the dictionary ---------
    private val KANA = mapOf(
        "あ" to "a", "い" to "i", "う" to "u", "え" to "e", "お" to "o", "か" to "ka", "き" to "ki", "く" to "ku", "け" to "ke", "こ" to "ko",
        "さ" to "sa", "し" to "shi", "す" to "su", "せ" to "se", "そ" to "so", "た" to "ta", "ち" to "chi", "つ" to "tsu", "て" to "te", "と" to "to",
        "な" to "na", "に" to "ni", "ぬ" to "nu", "ね" to "ne", "の" to "no", "は" to "ha", "ひ" to "hi", "ふ" to "fu", "へ" to "he", "ほ" to "ho",
        "ま" to "ma", "み" to "mi", "む" to "mu", "め" to "me", "も" to "mo", "や" to "ya", "ゆ" to "yu", "よ" to "yo",
        "ら" to "ra", "り" to "ri", "る" to "ru", "れ" to "re", "ろ" to "ro", "わ" to "wa", "ゐ" to "i", "ゑ" to "e", "を" to "o", "ん" to "n",
        "が" to "ga", "ぎ" to "gi", "ぐ" to "gu", "げ" to "ge", "ご" to "go", "ざ" to "za", "じ" to "ji", "ず" to "zu", "ぜ" to "ze", "ぞ" to "zo",
        "だ" to "da", "ぢ" to "ji", "づ" to "zu", "で" to "de", "ど" to "do", "ば" to "ba", "び" to "bi", "ぶ" to "bu", "べ" to "be", "ぼ" to "bo",
        "ぱ" to "pa", "ぴ" to "pi", "ぷ" to "pu", "ぺ" to "pe", "ぽ" to "po", "ゔ" to "vu",
        "ぁ" to "a", "ぃ" to "i", "ぅ" to "u", "ぇ" to "e", "ぉ" to "o", "ゃ" to "ya", "ゅ" to "yu", "ょ" to "yo", "ゎ" to "wa", "ゖ" to "ka", "ゕ" to "ka",
    )
    private val SMALL_V = mapOf("ぁ" to "a", "ぃ" to "i", "ぅ" to "u", "ぇ" to "e", "ぉ" to "o")
    // Words where は is the particle wa (greetings and particle pairs).
    private val KANA_WA = mapOf(
        "こんにちは" to "konnichiwa", "こんばんは" to "konbanwa", "では" to "dewa", "には" to "niwa", "とは" to "towa",
        "からは" to "karawa", "までは" to "madewa", "でわ" to "dewa", "ではない" to "dewanai", "じゃあね" to "jaane",
    )
    private val SMALL_Y = mapOf("ゃ" to "a", "ゅ" to "u", "ょ" to "o")

    private fun isKanji(cp: Int) = cp == 0x3005 || cp in 0x3400..0x9fff || cp in 0xf900..0xfaff || cp in 0x20000..0x3134f

    private fun kana(word: String): String {
        // Katakana to hiragana first: same table.
        val h = chars(word).map { ch ->
            val c = ch.codePointAt(0)
            if (c in 0x30a1..0x30f6) String(Character.toChars(c - 0x60)) else ch
        }
        if (h.any { isKanji(it.codePointAt(0)) }) return "" // kanji: ask the dictionary
        val joined = h.joinToString("")
        mapOf("は" to "wa", "へ" to "e", "を" to "o")[joined]?.let { return it }
        KANA_WA[joined]?.let { return it }
        val out = StringBuilder()
        var i = 0
        while (i < h.size) {
            val ch = h[i]
            val n = h.getOrNull(i + 1)
            if (ch == "っ" || ch == "ッ") {
                val r = n?.let { KANA[it] } ?: ""
                if (r.isNotEmpty()) out.append(if (r.startsWith("ch")) "t" else r.substring(0, 1))
                i++
                continue
            }
            if (ch == "ー") {
                val last = out.lastOrNull()
                if (last != null && last in "aeiou") out.append(last)
                i++
                continue
            }
            if (ch == "ん") {
                val nr = n?.let { KANA[it] } ?: ""
                out.append(if (nr.isNotEmpty() && nr[0] in "aiueoy") "n'" else "n")
                i++
                continue
            }
            var r = KANA[ch]
            if (r == null) {
                out.append(ch); i++; continue
            }
            // Loanword pairs with a small vowel: ファ fa, ティ ti, ディ di, ウィ wi,
            // シェ she, ジェ je, チェ che, ツァ tsa, トゥ tu, イェ ye.
            if (n != null && SMALL_V[n] != null && SMALL_V[ch] == null) {
                val v = SMALL_V.getValue(n)
                val st: String? = when {
                    (r == "te" || r == "de") && v == "i" -> r.substring(0, 1)
                    (r == "to" || r == "do") && v == "u" -> r.substring(0, 1)
                    r == "u" -> "w"
                    r == "i" && v == "e" -> "y"
                    r == "fu" || r == "vu" || r == "tsu" -> r.dropLast(1)
                    r == "shi" || r == "ji" || r == "chi" -> r.dropLast(1)
                    r == "ku" || r == "gu" -> r.substring(0, 1) + "w"
                    else -> null
                }
                if (st != null) {
                    out.append(st).append(v)
                    i += 2
                    continue
                }
            }
            if (n != null && SMALL_Y[n] != null && r.endsWith("i") && r != "i") {
                val y = SMALL_Y.getValue(n)
                r = when (r) {
                    "shi" -> "sh$y"
                    "chi" -> "ch$y"
                    "ji" -> "j$y"
                    else -> r.dropLast(1) + "y" + y
                }
                i++
            }
            out.append(r)
            i++
        }
        return out.toString()
    }

    // ---- Brahmic scripts: one table by offset inside each Unicode block ----
    // Devanagari, Bengali, Gurmukhi, Gujarati, Oriya, Tamil, Telugu, Kannada and
    // Malayalam share the ISCII layout, so one offset table reads them all.
    private val BR_BLOCKS = intArrayOf(0x0900, 0x0980, 0x0a00, 0x0a80, 0x0b00, 0x0b80, 0x0c00, 0x0c80, 0x0d00)
    private val BR_VOWEL = mapOf(
        0x05 to "a", 0x06 to "ā", 0x07 to "i", 0x08 to "ī", 0x09 to "u", 0x0a to "ū", 0x0b to "ṛ", 0x0d to "ê", 0x0e to "e", 0x0f to "e",
        0x10 to "ai", 0x11 to "ô", 0x12 to "o", 0x13 to "o", 0x14 to "au",
    )
    private val BR_SIGN = mapOf(
        0x3e to "ā", 0x3f to "i", 0x40 to "ī", 0x41 to "u", 0x42 to "ū", 0x43 to "ṛ", 0x45 to "ê", 0x46 to "e", 0x47 to "e", 0x48 to "ai",
        0x49 to "ô", 0x4a to "o", 0x4b to "o", 0x4c to "au",
    )
    // Tamil, Telugu, Kannada, Malayalam tell short e/o from long ē/ō.
    private val BR_DRAVIDIAN = setOf(0x0b80, 0x0c00, 0x0c80, 0x0d00)
    private val BR_LONG = mapOf(0x0f to "ē", 0x13 to "ō", 0x47 to "ē", 0x4b to "ō")
    // A nukta under a consonant makes another sound (ज़ z, फ़ f, ड़ ṛ).
    private val BR_NUKTA = mapOf("k" to "q", "kh" to "x", "g" to "ġ", "j" to "z", "ḍ" to "ṛ", "ḍh" to "ṛh", "ph" to "f", "y" to "y")
    // Malayalam chillu letters: a consonant with no vowel at all.
    private val ML_CHILLU = mapOf(0x54 to "m", 0x55 to "y", 0x56 to "ḻ", 0x7a to "ṇ", 0x7b to "n", 0x7c to "r", 0x7d to "l", 0x7e to "ḷ", 0x7f to "k")
    private val BR_CONS = mapOf(
        0x15 to "k", 0x16 to "kh", 0x17 to "g", 0x18 to "gh", 0x19 to "ṅ", 0x1a to "c", 0x1b to "ch", 0x1c to "j", 0x1d to "jh", 0x1e to "ñ",
        0x1f to "ṭ", 0x20 to "ṭh", 0x21 to "ḍ", 0x22 to "ḍh", 0x23 to "ṇ", 0x24 to "t", 0x25 to "th", 0x26 to "d", 0x27 to "dh", 0x28 to "n", 0x29 to "n",
        0x2a to "p", 0x2b to "ph", 0x2c to "b", 0x2d to "bh", 0x2e to "m", 0x2f to "y", 0x30 to "r", 0x31 to "r", 0x32 to "l", 0x33 to "ḷ", 0x34 to "ḻ",
        0x35 to "v", 0x36 to "ś", 0x37 to "ṣ", 0x38 to "s", 0x39 to "h", 0x58 to "q", 0x59 to "x", 0x5a to "ġ", 0x5b to "z", 0x5c to "ṛ", 0x5d to "ṛh",
        0x5e to "f", 0x5f to "y",
    )

    private fun brahmic(word: String, lang: String): String {
        val out = StringBuilder()
        var pendingA = false // a consonant still carrying its "a"
        var lastCons = "" // the consonant just written
        var double = false // Gurmukhi addak: double the next consonant
        val cs = chars(word)
        fun flushA() {
            if (pendingA) {
                out.append("a"); pendingA = false
            }
        }
        for (ch in cs) {
            val cp = ch.codePointAt(0)
            val blk = BR_BLOCKS.firstOrNull { cp >= it && cp < it + 0x80 }
            if (blk == null) {
                flushA(); out.append(ch); continue
            }
            val off = cp - blk
            val dra = blk in BR_DRAVIDIAN
            when {
                blk == 0x0d00 && ML_CHILLU[off] != null -> {
                    if (pendingA) out.append("a")
                    out.append(ML_CHILLU[off]); pendingA = false; lastCons = ""
                }
                blk == 0x0980 && off == 0x4e -> { // Bengali khanda ta
                    if (pendingA) out.append("a")
                    out.append("t"); pendingA = false; lastCons = ""
                }
                blk == 0x0a00 && off == 0x70 -> { // Gurmukhi tippi: nasal
                    flushA(); out.append("ṁ")
                }
                blk == 0x0a00 && off == 0x71 -> { // Gurmukhi addak
                    flushA(); double = true
                }
                BR_CONS[off] != null -> {
                    if (pendingA) out.append("a")
                    lastCons = BR_CONS.getValue(off)
                    if (double) {
                        out.append(lastCons[0]); double = false
                    }
                    out.append(lastCons)
                    pendingA = true
                }
                BR_SIGN[off] != null -> {
                    out.append((if (dra) BR_LONG[off] else null) ?: BR_SIGN[off]); pendingA = false
                }
                off == 0x4d -> pendingA = false // virama: no vowel
                BR_VOWEL[off] != null -> {
                    if (pendingA) out.append("a")
                    out.append((if (dra) BR_LONG[off] else null) ?: BR_VOWEL[off]); pendingA = false
                }
                off == 0x02 || off == 0x01 -> { // anusvara, candrabindu
                    flushA(); out.append("ṁ")
                }
                off == 0x03 -> {
                    flushA(); out.append("ḥ")
                }
                off == 0x3c -> { // nukta: changes the consonant before it
                    val nk = BR_NUKTA[lastCons]
                    if (lastCons.isNotEmpty() && nk != null && out.endsWith(lastCons)) {
                        out.setLength(out.length - lastCons.length)
                        out.append(nk)
                        lastCons = nk
                    }
                }
                off in 0x66..0x6f -> {
                    flushA(); out.append(off - 0x66)
                }
            }
        }
        // Hindi and Marathi drop the inherent vowel at the end of a word.
        if (pendingA && lang !in setOf("hi", "mr", "ne", "pa", "gu")) out.append("a")
        return out.toString()
    }

    // ---- Arabic, Persian, Urdu: letters plus whatever vowel marks are written --
    private val AR = mapOf(
        "ء" to "ʼ", "آ" to "ā", "أ" to "ʼa", "ؤ" to "ʼu", "إ" to "ʼi", "ئ" to "ʼi", "ا" to "ā", "ب" to "b", "ة" to "a", "ت" to "t",
        "ث" to "th", "ج" to "j", "ح" to "ḥ", "خ" to "kh", "د" to "d", "ذ" to "dh", "ر" to "r", "ز" to "z", "س" to "s", "ش" to "sh",
        "ص" to "ṣ", "ض" to "ḍ", "ط" to "ṭ", "ظ" to "ẓ", "ع" to "ʻ", "غ" to "gh", "ف" to "f", "ق" to "q", "ك" to "k", "ل" to "l",
        "م" to "m", "ن" to "n", "ه" to "h", "و" to "w", "ى" to "ā", "ي" to "y", "پ" to "p", "چ" to "ch", "ژ" to "zh", "گ" to "g",
        "ک" to "k", "ی" to "y", "ٹ" to "ṭ", "ڈ" to "ḍ", "ڑ" to "ṛ", "ں" to "n", "ہ" to "h", "ھ" to "h", "ے" to "e", "ۃ" to "a",
    )
    private val AR_MARK = mapOf(
        "َ" to "a", "ُ" to "u", "ِ" to "i", "ً" to "an", "ٌ" to "un", "ٍ" to "in", "ْ" to "", "ٰ" to "ā",
    )
    // Offline only for a word that is really vocalized: at least half of its
    // consonants carry a short vowel or sukun. One tanwin (شكراً) leaves the rest a
    // consonant skeleton, which misleads: ask the dictionary.
    private val AR_CONS = Regex("[بتثجحخدذرزسشصضطظعغفقكلمنهپچژگکٹڈڑ]")
    private val AR_VOWEL_MARKS = Regex("[َُِْ]")
    private val AR_DOUBLED = Regex("(kh|sh|th|dh|gh|[a-zʼʻḥṣḍṭẓ])$", RegexOption.IGNORE_CASE)
    private val AR_CASE = Regex("[ً-ُِ]")

    private fun arabic(word: String): String {
        val cons = AR_CONS.findAll(word).count()
        val marks = AR_VOWEL_MARKS.findAll(word).count()
        if (marks == 0 || marks * 2 < cons) return ""
        var out = StringBuilder()
        val cs = chars(word)
        var i = 0
        while (i < cs.size) {
            val ch = cs[i]
            val next = cs.getOrNull(i + 1) ?: ""
            when {
                ch == "ّ" -> { // shadda: double the consonant
                    AR_DOUBLED.find(out)?.let { out.append(it.value) }
                }
                AR_MARK[ch] != null -> {
                    out.append(AR_MARK[ch])
                    // ـًا / ـًى: the alif after a tanwin fatha only carries it, as in ـاً.
                    if (ch == "ً" && (next == "ا" || next == "ى")) i++
                }
                // ـاً (مرحباً): the alif is the seat of the tanwin, not a long ā.
                (ch == "ا" || ch == "ى") && next == "ً" -> {}
                // ـةٌ / ـةً / ـةٍ: ta marbuta is pronounced t before a case ending.
                (ch == "ة" || ch == "ۃ") && AR_CASE.containsMatchIn(next) -> out.append("t")
                ch == "ا" && out.isNotEmpty() && out.last() in "aiu" -> {
                    if (out.last() == 'a') out.setLength(out.length - 1)
                    out.append("ā")
                }
                ch == "و" && out.endsWith("u") && AR_MARK[next].isNullOrEmpty() -> {
                    out.setLength(out.length - 1); out.append("ū")
                }
                ch == "ي" && out.endsWith("i") && AR_MARK[next].isNullOrEmpty() -> {
                    out.setLength(out.length - 1); out.append("ī")
                }
                else -> {
                    val r = AR[ch]
                    val cp = ch.codePointAt(0)
                    out.append(r ?: if (cp in 0x0600..0x06ff) "" else ch)
                }
            }
            i++
        }
        if (out.startsWith("ʼ")) out = StringBuilder(out.substring(1))
        return out.toString()
    }

    // ---- Hebrew: only when pointed (niqqud); plain text goes to the dictionary --
    private val HE = mapOf(
        "א" to "", "ב" to "v", "ג" to "g", "ד" to "d", "ה" to "h", "ו" to "v", "ז" to "z", "ח" to "ḥ", "ט" to "t", "י" to "y",
        "כ" to "kh", "ך" to "kh", "ל" to "l", "מ" to "m", "ם" to "m", "נ" to "n", "ן" to "n", "ס" to "s", "ע" to "", "פ" to "f",
        "ף" to "f", "צ" to "ts", "ץ" to "ts", "ק" to "k", "ר" to "r", "ש" to "sh", "ת" to "t",
    )
    private val HE_DAGESH = mapOf("ב" to "b", "כ" to "k", "פ" to "p")
    private val HE_VOW = mapOf(
        "ְ" to "e", "ֱ" to "e", "ֲ" to "a", "ֳ" to "o", "ִ" to "i", "ֵ" to "e", "ֶ" to "e",
        "ַ" to "a", "ָ" to "a", "ֹ" to "o", "ֺ" to "o", "ֻ" to "u",
    )

    private fun hebrew(word: String): String {
        // Pointed text only: vowel points on at least half of the letters.
        val letters = word.count { it in 'א'..'ת' }
        val vowels = word.count { it in 'ְ'..'ֻ' || it == 'ׇ' }
        if (vowels == 0 || vowels * 2 < letters) return ""
        val out = StringBuilder()
        val cs = chars(word)
        var i = 0
        while (i < cs.size) {
            val ch = cs[i]
            val base = HE[ch]
            if (base == null) {
                HE_VOW[ch]?.let { out.append(it) }
                i++
                continue
            }
            val marks = ArrayList<String>()
            var j = i + 1
            while (j < cs.size && cs[j].codePointAt(0) in 0x0591..0x05c7) marks.add(cs[j++])
            var c: String = base
            if ("ּ" in marks && HE_DAGESH[ch] != null) c = HE_DAGESH.getValue(ch)
            if (ch == "ש" && "ׂ" in marks) c = "s"
            if (ch == "ו" && "ֹ" in marks) {
                out.append("o"); i = j; continue
            }
            if (ch == "ו" && "ּ" in marks && marks.size == 1) {
                out.append("u"); i = j; continue
            }
            out.append(c)
            for (m in marks) if (HE_VOW[m] != null && !(m == "ְ" && j >= cs.size)) out.append(HE_VOW[m])
            i = j
        }
        return out.toString()
    }

    // ---- Ethiopic (Amharic, Tigrinya): an abugida laid out in rows of eight -
    private val ETH_CONS = arrayOf(
        "h", "l", "ḥ", "m", "ś", "r", "s", "sh", "q", "qw", "qh", "qhw", "b", "v", "t", "ch",
        "ḫ", "ḫw", "n", "ñ", "ʼ", "k", "kw", "kh", "khw", "w", "ʻ", "z", "zh", "y", "d", "dd", "j", "g", "gw", "gg",
        "ṭ", "ch'", "p'", "ts'", "ṡ", "f", "p",
    )
    private val ETH_VOW = arrayOf("ä", "u", "i", "a", "e", "ə", "o", "wa")
    // The laryngeals (ሀ ሐ ኀ አ ዐ) say "a" in the first order, not "ä".
    private val ETH_LARYNGEAL = setOf(0, 2, 16, 20, 26)

    private fun ethiopic(word: String): String {
        val out = StringBuilder()
        val cs = chars(word)
        for ((i, ch) in cs.withIndex()) {
            val c = ch.codePointAt(0)
            if (c < 0x1200 || c > 0x135a) {
                out.append(ch); continue
            }
            val row = (c - 0x1200) / 8
            val col = (c - 0x1200) % 8
            val cons = ETH_CONS.getOrNull(row) ?: continue
            var v = ETH_VOW[col]
            if (col == 0 && row in ETH_LARYNGEAL) v = "a"
            // The 6th order is a consonant with or without a short ə: silent at
            // the end of a word and after a vowel, said between two consonants.
            if (col == 5) v = if (i == cs.size - 1 || (out.isNotEmpty() && out.last() in "aeiouäə")) "" else "ə"
            out.append(cons).append(v)
        }
        return out.toString()
    }

    // ---- Georgian, Armenian: alphabets, one letter at a time ---------------
    private val KA = mapOf(
        "ა" to "a", "ბ" to "b", "გ" to "g", "დ" to "d", "ე" to "e", "ვ" to "v", "ზ" to "z", "თ" to "t", "ი" to "i", "კ" to "k'",
        "ლ" to "l", "მ" to "m", "ნ" to "n", "ო" to "o", "პ" to "p'", "ჟ" to "zh", "რ" to "r", "ს" to "s", "ტ" to "t'", "უ" to "u",
        "ფ" to "p", "ქ" to "k", "ღ" to "gh", "ყ" to "q'", "შ" to "sh", "ჩ" to "ch", "ც" to "ts", "ძ" to "dz", "წ" to "ts'",
        "ჭ" to "ch'", "ხ" to "kh", "ჯ" to "j", "ჰ" to "h",
    )
    private val HY = mapOf(
        "ա" to "a", "բ" to "b", "գ" to "g", "դ" to "d", "ե" to "e", "զ" to "z", "է" to "ē", "ը" to "ə", "թ" to "tʻ", "ժ" to "zh",
        "ի" to "i", "լ" to "l", "խ" to "kh", "ծ" to "ts", "կ" to "k", "հ" to "h", "ձ" to "dz", "ղ" to "gh", "ճ" to "ch", "մ" to "m",
        "յ" to "y", "ն" to "n", "շ" to "sh", "ո" to "o", "չ" to "chʻ", "պ" to "p", "ջ" to "j", "ռ" to "ṙ", "ս" to "s", "վ" to "v",
        "տ" to "t", "ր" to "r", "ց" to "tsʻ", "ւ" to "w", "փ" to "pʻ", "ք" to "kʻ", "օ" to "ō", "ֆ" to "f", "և" to "ev",
    )

    private fun table(word: String, map: Map<String, String>): String {
        val sb = StringBuilder()
        for (ch in chars(word)) sb.append(map[lower(ch)] ?: ch)
        return sb.toString().replace("ow", "u")
    }

    private fun armenian(word: String): String {
        val w = lower(word)
        var out = table(w, HY)
        val wc = chars(w)
        // A word that starts with ե says ye, with ո before a consonant vo.
        if (wc.firstOrNull() == "ե") out = "y$out"
        else if (wc.firstOrNull() == "ո" && wc.size > 1 && wc[1] != "ւ") out = "v$out"
        return if (chars(word).firstOrNull() != wc.firstOrNull() && out.isNotEmpty()) cap(out) else out
    }

    private fun georgian(word: String): String {
        // Mtavruli capitals (U+1C90) read like the plain letters (U+10D0).
        val sb = StringBuilder()
        for (ch in chars(word)) {
            val cp = ch.codePointAt(0)
            sb.append(if (cp in 0x1c90..0x1cbf) String(Character.toChars(cp - 0x1c90 + 0x10d0)) else ch)
        }
        return table(sb.toString(), KA)
    }

    /** The script of a word, by the first family that matches (same order as translit.js). */
    fun scriptOf(word: String): String {
        val cps = word.codePoints().toArray()
        fun any(vararg r: IntRange) = cps.any { c -> r.any { c in it } }
        val kanaR = 0x3040..0x30ff
        return when {
            any(0x3400..0x9fff, 0xf900..0xfaff, 0x20000..0x3134f) && !any(kanaR) -> "han"
            any(kanaR) -> "kana"
            any(0xac00..0xd7a3) -> "hangul"
            any(0x0400..0x04ff) -> "cyrillic"
            any(0x0370..0x03ff, 0x1f00..0x1fff) -> "greek"
            any(0x0590..0x05ff) -> "hebrew"
            any(0x0600..0x06ff, 0x0750..0x077f) -> "arabic"
            any(0x0900..0x0d7f) -> "brahmic"
            any(0x1200..0x137f) -> "ethiopic"
            any(0x10a0..0x10ff, 0x1c90..0x1cbf) -> "georgian"
            any(0x0d80..0x0dff) -> "sinhala"
            any(0x0f00..0x0fff) -> "tibetan"
            any(0x0530..0x058f) -> "armenian"
            any(0x0e00..0x0e7f) -> "thai"
            any(0x1780..0x17ff) -> "khmer"
            any(0x0e80..0x0eff) -> "lao"
            any(0x1000..0x109f) -> "myanmar"
            any(0x41..0x5a, 0x61..0x7a, 0xc0..0x24f) -> "latin"
            else -> ""
        }
    }

    /** "" means: read it some other way (Chinese: ZhDict; the rest: Google for the line). */
    fun romanize(word: String, lang: String): String {
        val l = base(lang)
        return when (scriptOf(word)) {
            "cyrillic" -> cyrillic(word, l)
            "greek" -> greek(word)
            "hangul" -> korean(word)
            "kana" -> kana(word)
            "brahmic" -> brahmic(word, l)
            "arabic" -> arabic(word)
            "hebrew" -> if (l == "yi") "" else hebrew(word) // Yiddish spells its vowels
            "ethiopic" -> ethiopic(word)
            "georgian" -> georgian(word)
            "armenian" -> armenian(word)
            else -> ""
        }
    }

    /** Does this word need a reading at all? Latin-letter words do not. */
    fun needsReading(word: String): Boolean = scriptOf(word).let { it.isNotEmpty() && it != "latin" }
}
