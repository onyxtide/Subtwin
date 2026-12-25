package app.subtwin

/** Small decisions about subtitle lines, kept free of Android so unit tests can check them. */
object Logic {

    /** The new caption is the old one with more words at its end (YouTube writes captions word by word). */
    fun grows(old: String, new: String): Boolean {
        val a = old.trim().trimEnd('.', '…', ',')
        return a.isNotEmpty() && new.length > old.length && new.trim().startsWith(a, ignoreCase = true)
    }

    private val STAGE = Regex("[\\[(（【〔][^\\])）】〕]*[\\])）】〕]")
    private val NOTES = Regex("[♪♫♬]+")

    /**
     * What a voice should say of a line: sound descriptions such as [music] or (sighs)
     * and note signs left out, as in the extension. "" when nothing is left to say.
     */
    fun speakable(line: String): String {
        val t = line.replace(STAGE, " ").replace(NOTES, " ").replace(Regex("\\s+"), " ").trim()
        return if (t.any { it.isLetterOrDigit() }) t else ""
    }

    /** Languages whose own letters fit [text]: a Latin line is never Greek or Chinese. */
    private fun scriptFits(text: String, lang: String): Boolean {
        val letters = text.filter { it.isLetter() }
        if (letters.isEmpty()) return true
        val want = Langs.get(lang)?.native?.firstOrNull { it.isLetter() }?.let { Character.UnicodeScript.of(it.code) } ?: return true
        if (lang.substringBefore('-').equals("sr", true) &&
            letters.any { Character.UnicodeScript.of(it.code) == Character.UnicodeScript.LATIN }) return true
        if (want == Character.UnicodeScript.HAN || want == Character.UnicodeScript.HIRAGANA || want == Character.UnicodeScript.KATAKANA) {
            return letters.any {
                val s = Character.UnicodeScript.of(it.code)
                s == Character.UnicodeScript.HAN || s == Character.UnicodeScript.HIRAGANA || s == Character.UnicodeScript.KATAKANA
            }
        }
        return letters.any { Character.UnicodeScript.of(it.code) == want }
    }

    /** A guess of the language reader is trusted on its own from here. */
    private const val SURE_LETTERS = 20
    private const val SURE = 0.8f

    fun sure(text: String, cands: List<Pair<String, Float>>): String? {
        val top = usable(cands).firstOrNull() ?: return null
        return top.first.takeIf { top.second >= SURE && text.count { c -> c.isLetter() } >= SURE_LETTERS }
    }

    /** Best first, without "und" and without the romanized variants (ja-Latn): subtitles are not written so. */
    private fun usable(cands: List<Pair<String, Float>>) =
        cands.filter { it.first != "und" && !it.first.endsWith("-Latn", true) }.sortedByDescending { it.second }

    /**
     * The language of a line. Two or three words are too little for the reader: "Vale,
     * vamos" came back as Portuguese, so the panel asked for two translations and showed
     * the third-language box. A long, clear line is believed. A short or unclear one is
     * taken for the language the lines before it were in ([track]), then for one of
     * [likely] (the pair in use first, then the other saved pairs), when the reader
     * finds that possible.
     */
    fun pickLang(text: String, cands: List<Pair<String, Float>>, track: String, likely: List<String>): String {
        sure(text, cands)?.let { return it }
        val list = usable(cands)
        val short = text.count { it.isLetter() } < 12
        if (track.isNotEmpty() && scriptFits(text, track)) {
            if (short || list.isEmpty() || list.any { Langs.same(it.first, track) && it.second >= 0.05f }) return track
        }
        val top = list.firstOrNull() ?: return "und"
        for (p in likely) if (list.any { Langs.same(it.first, p) && it.second >= 0.15f }) return p
        return if (top.second >= 0.5f) top.first else "und"
    }

    /**
     * Letters read wrongly rather than words: long enough to tell, and in no language the
     * reader would name. Null when the line is too short to say.
     */
    fun nonsense(text: String, cands: List<Pair<String, Float>>): Boolean? {
        if (text.count { it.isLetter() } < 12) return null
        return (usable(cands).firstOrNull()?.second ?: 0f) < 0.6f
    }

    /** One line, whatever the translator put between its parts: the panel wraps by itself. */
    fun oneLine(s: String): String = s.replace(Regex("\\s*[\\r\\n]+\\s*"), " ").trim()
}
