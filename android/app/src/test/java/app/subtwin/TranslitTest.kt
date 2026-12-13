package app.subtwin

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The Kotlin port must read every word exactly like the extension's translit.js.
 * translit-vectors.tsv is written by node from translit.js (its test cases plus
 * extra words per script): word, language, reading, needs-reading flag.
 */
class TranslitTest {
    @Test
    fun matchesExtension() {
        val text = javaClass.classLoader!!.getResource("translit-vectors.tsv").readText()
        val bad = mutableListOf<String>()
        var n = 0
        for (line in text.lines()) {
            if (line.isBlank()) continue
            val (word, lang, reading, needs) = line.split('\t')
            n++
            val got = Translit.romanize(word, lang)
            if (got != reading) bad.add("$word ($lang): expected \"$reading\", got \"$got\"")
            if (Translit.needsReading(word) != (needs == "1")) bad.add("$word: needsReading differs")
        }
        assertEquals("too few vectors", true, n > 200)
        assertEquals("of $n words:\n" + bad.joinToString("\n"), 0, bad.size)
    }
}
