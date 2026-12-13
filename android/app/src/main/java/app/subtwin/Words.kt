package app.subtwin

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/**
 * Your word list (the Words tab): every word you save or mark as known, with its
 * reading and its translation in your language. Known words lose their pinyin in
 * the overlay, the same rule as the extension.
 */
object Words {
    data class Word(
        val word: String,
        val lang: String,
        var reading: String,
        var translation: String,
        var known: Boolean,
        val time: Long,
        /** The subtitle line the word came from, and that line in your language. */
        var ctx: String = "",
        var ctxTr: String = "",
    )

    private var list: MutableList<Word>? = null
    private lateinit var file: File
    private val listeners = mutableListOf<() -> Unit>()
    private val writer = Executors.newSingleThreadExecutor()

    @Synchronized
    fun init(ctx: Context) {
        if (list != null) return
        file = File(ctx.filesDir, "words.json")
        val l = mutableListOf<Word>()
        if (file.exists()) {
            try {
                val a = JSONArray(file.readText())
                for (i in 0 until a.length()) {
                    val o = a.getJSONObject(i)
                    l.add(
                        Word(
                            o.getString("w"), o.optString("lang"), o.optString("r"), o.optString("t"),
                            o.optBoolean("k"), o.optLong("time"), o.optString("ctx"), o.optString("ctxTr")
                        )
                    )
                }
            } catch (_: Exception) {
                // Never drop the user's list silently: keep the unreadable file aside.
                file.renameTo(File(ctx.filesDir, "words-unreadable-${System.currentTimeMillis()}.json"))
            }
        }
        list = l
    }

    private fun base(lang: String) = lang.substringBefore('-').lowercase()

    @Synchronized
    fun all(): List<Word> = list.orEmpty().sortedByDescending { it.time }

    @Synchronized
    fun find(word: String, lang: String): Word? =
        list.orEmpty().firstOrNull { it.word.equals(word, ignoreCase = true) && base(it.lang) == base(lang) }

    fun isKnown(word: String, lang: String) = find(word, lang)?.known == true

    @Synchronized
    fun save(
        word: String, lang: String, reading: String, translation: String, known: Boolean,
        ctx: String = "", ctxTr: String = "",
    ) {
        val l = list ?: return
        val w = find(word, lang)
        if (w == null) {
            l.add(Word(word, lang, reading, translation, known, System.currentTimeMillis(), ctx, ctxTr))
        } else {
            if (reading.isNotBlank()) w.reading = reading
            if (translation.isNotBlank()) w.translation = translation
            // Keep the first sentence you met the word in; fill it only when missing.
            if (w.ctx.isBlank() && ctx.isNotBlank()) {
                w.ctx = ctx
                w.ctxTr = ctxTr
            }
            w.known = known
        }
        persist()
    }

    @Synchronized
    fun remove(word: Word) {
        list?.remove(word)
        persist()
    }

    /** Snapshot now, write in the background: temp file, then rename (no half-written list). */
    private fun persist() {
        val a = JSONArray()
        for (w in list.orEmpty()) {
            a.put(
                JSONObject().put("w", w.word).put("lang", w.lang).put("r", w.reading).put("t", w.translation)
                    .put("k", w.known).put("time", w.time)
                    .apply { if (w.ctx.isNotBlank()) put("ctx", w.ctx).put("ctxTr", w.ctxTr) }
            )
        }
        val text = a.toString()
        val target = file
        writer.execute {
            try {
                val tmp = File(target.parentFile, target.name + ".tmp")
                tmp.writeText(text)
                if (!tmp.renameTo(target)) {
                    target.delete()
                    tmp.renameTo(target)
                }
            } catch (_: Exception) {
            }
        }
        listeners.toList().forEach { it() }
    }

    fun listen(l: () -> Unit) = listeners.add(l)
    fun unlisten(l: () -> Unit) = listeners.remove(l)

    /**
     * CSV that Anki and spreadsheets can import. Starts with a UTF-8 byte order mark
     * so Excel shows Greek and Chinese correctly.
     */
    fun csv(): String {
        fun q(s: String) = "\"" + s.replace("\"", "\"\"") + "\""
        val sb = StringBuilder("\uFEFFword,reading,translation,language,known,sentence,sentence_translation\n")
        for (w in all()) {
            sb.append(
                listOf(
                    q(w.word), q(w.reading), q(w.translation), q(w.lang), if (w.known) "1" else "0", q(w.ctx), q(w.ctxTr)
                ).joinToString(",")
            ).append('\n')
        }
        return sb.toString()
    }
}
