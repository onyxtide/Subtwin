package app.subtwin

import android.content.Context

/**
 * Chinese word list (CC-CEDICT, CC BY-SA 4.0, built by tools/build-android-pinyin.py)
 * used for word splitting, pinyin and short glosses.
 *
 * The 10 MB file stays as one UTF-8 byte array with a line index (about 11 MB in
 * memory), searched with binary search. UTF-8 byte order is code point order,
 * which is how the build script sorts the lines.
 */
object ZhDict {
    data class Entry(val word: String, val pinyin: String, val gloss: String)

    @Volatile private var data: ByteArray? = null
    @Volatile private var lines: IntArray = IntArray(0)
    private const val MAX_WORD = 8

    fun load(ctx: Context) {
        if (data != null) return
        synchronized(this) {
            if (data != null) return
            val b = ctx.assets.open("zh_words.tsv").use { it.readBytes() }
            var n = 0
            for (x in b) if (x == '\n'.code.toByte()) n++
            val idx = IntArray(n)
            var j = 0
            idx[j++] = 0
            for (i in b.indices) if (b[i] == '\n'.code.toByte() && j < n) idx[j++] = i + 1
            lines = idx
            data = b
        }
    }

    val ready get() = data != null

    private fun cmp(b: ByteArray, start: Int, key: ByteArray): Int {
        var i = 0
        while (true) {
            // A malformed last line (no tab before the end of the file) ends the key.
            if (start + i >= b.size) return if (i == key.size) 0 else -1
            val c = b[start + i]
            val atEnd = c == '\t'.code.toByte()
            if (i == key.size) return if (atEnd) 0 else 1
            if (atEnd) return -1
            val d = (c.toInt() and 0xff) - (key[i].toInt() and 0xff)
            if (d != 0) return d
            i++
        }
    }

    fun lookup(word: String): Entry? {
        val b = data ?: return null
        val key = word.toByteArray(Charsets.UTF_8)
        var lo = 0
        var hi = lines.size - 1
        while (lo <= hi) {
            val mid = (lo + hi) ushr 1
            val c = cmp(b, lines[mid], key)
            when {
                c == 0 -> {
                    val s = lines[mid]
                    var e = s
                    while (e < b.size && b[e] != '\n'.code.toByte()) e++
                    val parts = String(b, s, e - s, Charsets.UTF_8).split('\t')
                    return Entry(parts[0], parts.getOrElse(1) { "" }, parts.getOrElse(2) { "" })
                }
                c < 0 -> lo = mid + 1
                else -> hi = mid - 1
            }
        }
        return null
    }

    private fun hanAt(s: String, i: Int) = Character.UnicodeScript.of(s.codePointAt(i)) == Character.UnicodeScript.HAN
    private fun width(s: String, i: Int) = Character.charCount(s.codePointAt(i))

    /** Characters (code points, so rare Han outside the BMP count as one) from [i], up to [max]. */
    private fun hanRunEnds(s: String, i: Int, max: Int): IntArray {
        val ends = ArrayList<Int>()
        var j = i
        while (j < s.length && ends.size < max && hanAt(s, j)) {
            j += width(s, j)
            ends.add(j)
        }
        return ends.toIntArray()
    }

    /**
     * Splits a line into words (longest dictionary match first). Non-Chinese runs
     * are split at spaces so each Latin word can be tapped on its own.
     */
    fun segment(text: String): List<Token> {
        val out = mutableListOf<Token>()
        var i = 0
        while (i < text.length) {
            if (!hanAt(text, i)) {
                var j = i + width(text, i)
                while (j < text.length && !hanAt(text, j)) j += width(text, j)
                Regex("\\s+|\\S+").findAll(text.substring(i, j)).forEach { out.add(Token(it.value, null, null)) }
                i = j
                continue
            }
            val ends = hanRunEnds(text, i, MAX_WORD)
            var k = ends.size - 1
            var matched: Entry? = null
            while (k >= 0) {
                val e = lookup(text.substring(i, ends[k]))
                if (e != null) {
                    matched = e
                    break
                }
                k--
            }
            if (matched != null) {
                out.add(Token(text.substring(i, ends[k]), matched.pinyin, matched.gloss))
                i = ends[k]
            } else {
                val e = ends.firstOrNull() ?: (i + width(text, i))
                out.add(Token(text.substring(i, e), null, null))
                i = e
            }
        }
        return out
    }
}

/** One word of a subtitle line. [reading] is pinyin or romanization, [gloss] a short meaning. */
data class Token(val text: String, val reading: String?, val gloss: String?) {
    val isWord get() = text.any { it.isLetter() }
}
