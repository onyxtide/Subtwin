package app.subtwin

import android.content.Context

/**
 * Per-character data for the word card, as in the extension: each character's
 * meaning, the parts it is built from, and how it came to be (a hint, or which part
 * gives the meaning and which the sound). Data: Make Me a Hanzi (LGPL-3.0+),
 * assets/zh_chars.tsv built by android/tools/build-zhchars.py.
 */
object ZhChars {
    data class Info(
        val def: String, val decomp: String, val radical: String,
        val type: String, val hint: String, val phonetic: String, val semantic: String,
    )

    /** One part of a character: the part, its pinyin and a short meaning. */
    data class Part(val c: String, val py: String, val def: String)

    /** A character of the word with its reading and meaning, and its parts. */
    data class Row(val c: String, val py: String, val def: String, val info: Info?, val parts: List<Part>)

    @Volatile private var map: Map<String, Info>? = null

    fun load(ctx: Context) {
        if (map != null) return
        synchronized(this) {
            if (map != null) return
            val m = HashMap<String, Info>(12_000)
            try {
                ctx.assets.open("zh_chars.tsv").bufferedReader().useLines { lines ->
                    for (l in lines) {
                        val p = l.split('\t')
                        if (p.size < 2) continue
                        fun at(i: Int) = p.getOrElse(i) { "" }
                        m[p[0]] = Info(at(1), at(2), at(3), at(4), at(5), at(6), at(7))
                    }
                }
            } catch (_: Exception) {
            }
            map = m
        }
    }

    fun info(c: String): Info? = map?.get(c)

    private val IDC = Regex("[\\u2FF0-\\u2FFF？?]")

    private fun isHan(cp: Int) = Character.UnicodeScript.of(cp) == Character.UnicodeScript.HAN
    private fun isRadical(cp: Int) = cp in 0x2E80..0x2FDF || cp in 0x31C0..0x31EF

    /** A CC-CEDICT gloss cut to its first sense, without its markup. */
    private fun shortDef(d: String): String {
        if (Regex("^(CL:|surname\\b|variant of\\b|old variant of\\b|used in\\b)", RegexOption.IGNORE_CASE).containsMatchIn(d)) return ""
        return d.replace(Regex("[^\\s|]+\\|([^\\s\\[]+)\\[[^\\]]*\\]"), "$1").replace(Regex("\\[[a-z0-9 ]+\\]", RegexOption.IGNORE_CASE), "")
            .split(';', ',', '/').first().trim()
    }

    private fun cps(s: String): List<String> {
        val out = ArrayList<String>()
        var i = 0
        while (i < s.length) {
            val n = Character.charCount(s.codePointAt(i))
            out.add(s.substring(i, i + n))
            i += n
        }
        return out
    }

    /**
     * Rows for the Chinese characters of [word] (at most six), each with up to four
     * parts. [syllables] is the word's pinyin, one syllable per character when known,
     * so 行 reads háng in 银行 and xíng in 行走.
     */
    fun rows(word: String, syllables: List<String>): List<Row> {
        val chars = cps(word)
        val han = chars.filter { isHan(it.codePointAt(0)) }.distinct().take(6)
        return han.map { c ->
            val e = ZhDict.lookup(c)
            val i = chars.indexOf(c)
            val py = if (syllables.size == chars.size && i >= 0) syllables[i] else e?.pinyin.orEmpty()
            val inf = info(c)
            val parts = ArrayList<Part>()
            if (inf != null && inf.decomp.isNotBlank()) {
                for (p in cps(inf.decomp).distinct()) {
                    val cp = p.codePointAt(0)
                    if (IDC.matches(p) || p == c || (!isHan(cp) && !isRadical(cp))) continue
                    val pe = ZhDict.lookup(p)
                    val pd = info(p)?.def?.takeIf { it.isNotBlank() }?.let { shortDef(it) } ?: shortDef(pe?.gloss.orEmpty())
                    parts.add(Part(p, pe?.pinyin?.lowercase().orEmpty(), pd))
                    if (parts.size >= 4) break
                }
            }
            val def = e?.gloss?.let { g -> if (g.length > 140) g.take(140).substringBeforeLast(';') + "; ..." else g }
            Row(c, py, def?.ifBlank { null } ?: inf?.def.orEmpty(), inf, parts)
        }
    }
}
