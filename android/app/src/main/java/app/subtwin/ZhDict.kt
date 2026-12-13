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

    private fun isHan(c: Char) = Character.UnicodeScript.of(c.code) == Character.UnicodeScript.HAN

    /** Splits a line into words (longest dictionary match first); non-Chinese runs stay whole. */
    fun segment(text: String): List<Token> {
        val out = mutableListOf<Token>()
        var i = 0
        while (i < text.length) {
            val c = text[i]
            if (!isHan(c)) {
                var j = i + 1
                while (j < text.length && !isHan(text[j])) j++
                out.add(Token(text.substring(i, j), null, null))
                i = j
                continue
            }
            var matched: Entry? = null
            var len = minOf(MAX_WORD, text.length - i)
            while (len >= 1) {
                val cand = text.substring(i, i + len)
                if (cand.all { isHan(it) }) {
                    val e = lookup(cand)
                    if (e != null) {
                        matched = e
                        break
                    }
                }
                len--
            }
            if (matched != null) {
                out.add(Token(text.substring(i, i + len), matched.pinyin, matched.gloss))
                i += len
            } else {
                out.add(Token(c.toString(), null, null))
                i++
            }
        }
        return out
    }
}

/** One word of a subtitle line. [reading] is pinyin or romanization, [gloss] a short meaning. */
data class Token(val text: String, val reading: String?, val gloss: String?) {
    val isWord get() = text.any { it.isLetter() }
}
