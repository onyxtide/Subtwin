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
        var time: Long,
        /** The subtitle line the word came from, and that line in your language. */
        var ctx: String = "",
        var ctxTr: String = "",
    )

    private var list: MutableList<Word>? = null
    private lateinit var file: File
    private val listeners = java.util.concurrent.CopyOnWriteArrayList<() -> Unit>()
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
                            o.getString("w"), o.str("lang"), o.str("r"), o.str("t"),
                            o.optBoolean("k"), o.optLong("time"), o.str("ctx"), o.str("ctxTr")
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

    private fun base(lang: String) = Langs.base(lang)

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

    /** Reading and meaning corrected by hand in the Words tab. */
    @Synchronized
    fun edit(w: Word, reading: String, translation: String, known: Boolean) {
        w.reading = reading.trim()
        w.translation = translation.trim()
        w.known = known
        persist()
    }

    /** Several at once (Select in the Words tab, or Clear this list). */
    @Synchronized
    fun removeAll(words: Collection<Word>) {
        list?.removeAll(words.toSet())
        persist()
    }

    /** Undo of a removal: the same entries back, as they were. */
    @Synchronized
    fun putBack(words: Collection<Word>) {
        val l = list ?: return
        for (w in words) if (find(w.word, w.lang) == null) l.add(w)
        persist()
    }

    @Synchronized
    fun setKnown(words: Collection<Word>, known: Boolean) {
        for (w in words) w.known = known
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
        listeners.forEach { it() }
    }

    fun listen(l: () -> Unit) = listeners.add(l)
    fun unlisten(l: () -> Unit) = listeners.remove(l)

    // ---- backup and restore, the same file as the extension's Settings > About ----

    /** Words are keyed as written for Chinese and Japanese, lower-cased for scripts with capitals. */
    private val CASED = Regex("[A-Za-z\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff\u0530-\u058f\u10a0-\u10ff\u1c90-\u1cbf\u1e00-\u1eff\u1f00-\u1fff]")
    private fun keyOf(w: String) = if (CASED.containsMatchIn(w)) w.lowercase() else w

    /**
     * A Subtwin backup: {app, v, made, version, sync, local: {knownWords, knownInfo,
     * studyInfo}, android}. The extension restores it (sync holds the settings both share,
     * android the phone's own; keys are never in it), and so does this app.
     */
    @Synchronized
    fun backupJson(version: String, mineLang: String, sync: JSONObject = JSONObject(), phone: JSONObject? = null): String {
        val known = JSONArray()
        val info = JSONObject()
        val study = JSONObject()
        for (w in list.orEmpty()) {
            val k = keyOf(w.word)
            val e = JSONObject().put("tr", w.translation).put("lang", mineLang).put("l", w.lang).put("py", w.reading).put("t", w.time)
            if (w.ctx.isNotBlank()) e.put("sent", w.ctx)
            if (w.ctxTr.isNotBlank()) e.put("sentTr", w.ctxTr)
            if (w.known) {
                known.put(k)
                info.put(k, e)
            } else {
                study.put(k, e)
            }
        }
        // The maps above key a word by its spelling only, so the same spelling in two
        // languages shares one entry there. This list keeps every word whole for the
        // app's own restore; the extension ignores keys it does not know.
        val all = JSONArray()
        for (w in list.orEmpty()) {
            all.put(
                JSONObject().put("w", w.word).put("lang", w.lang).put("r", w.reading).put("t", w.translation)
                    .put("k", w.known).put("time", w.time).put("ctx", w.ctx).put("ctxTr", w.ctxTr)
            )
        }
        val made = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", java.util.Locale.ROOT)
            .apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }.format(java.util.Date())
        return JSONObject().put("app", "subtwin").put("v", 1).put("made", made).put("version", "android-$version")
            // Settings the extension shares, under its names, so a restore there sets them
            // too; the phone's own settings ride in "android", which the extension skips.
            .put("sync", sync)
            .apply { if (phone != null) put("android", phone) }
            .put(
                "local", JSONObject().put("knownWords", known).put("knownInfo", info).put("studyInfo", study)
                    .put("androidWords", all)
            )
            .toString(1)
    }

    /**
     * Adds the words of a backup (from this app or the extension) to the list, never
     * removing any. A word already here keeps what it has and only fills what is
     * missing; its Known / To study state follows the backup when the backup's entry
     * is newer. Returns the number of new words, or -1 when the file is no backup.
     */
    fun restore(json: String, fallbackLang: String): Int {
        val o = try {
            JSONObject(json)
        } catch (_: Exception) {
            return -1
        }
        if (o.str("app") != "subtwin") return -1
        val local = o.optJSONObject("local") ?: return -1
        val info = local.optJSONObject("knownInfo") ?: JSONObject()
        val study = local.optJSONObject("studyInfo") ?: JSONObject()
        val known = local.optJSONArray("knownWords") ?: JSONArray()
        var added = 0
        synchronized(this) {
            val l = list ?: return -1
            fun take(word: String, e: JSONObject, isKnown: Boolean) {
                val w = word.trim().take(80)
                if (w.isEmpty()) return
                val han = w.any { Character.UnicodeScript.of(it.code) == Character.UnicodeScript.HAN }
                val kana = w.any {
                    val sc = Character.UnicodeScript.of(it.code)
                    sc == Character.UnicodeScript.HIRAGANA || sc == Character.UnicodeScript.KATAKANA
                }
                val lang = e.str("l").ifBlank { if (kana) "ja" else if (han) "zh-CN" else fallbackLang }
                val t = e.optLong("t").takeIf { it > 0 } ?: System.currentTimeMillis()
                val have = find(w, lang)
                if (have == null) {
                    l.add(
                        Word(
                            w, lang, e.str("py"), e.str("tr"), isKnown, t,
                            e.str("sent"), e.str("sentTr")
                        )
                    )
                    added++
                } else {
                    if (have.reading.isBlank()) have.reading = e.str("py")
                    if (have.translation.isBlank()) have.translation = e.str("tr")
                    if (have.ctx.isBlank() && e.str("sent").isNotBlank()) {
                        have.ctx = e.str("sent")
                        have.ctxTr = e.str("sentTr")
                    }
                    if (t > have.time) {
                        have.known = isKnown
                        have.time = t
                    }
                }
            }
            val whole = local.optJSONArray("androidWords")
            if (whole != null) {
                // A backup from this app: every word with its own language.
                for (i in 0 until whole.length()) {
                    val a = whole.optJSONObject(i) ?: continue
                    val e = JSONObject().put("l", a.str("lang")).put("py", a.str("r"))
                        .put("tr", a.str("t")).put("t", a.optLong("time"))
                        .put("sent", a.str("ctx")).put("sentTr", a.str("ctxTr"))
                    take(a.str("w"), e, a.optBoolean("k"))
                }
            } else {
                for (i in 0 until known.length()) {
                    val w = known.str(i)
                    take(w, info.optJSONObject(w) ?: JSONObject(), true)
                }
                for (w in study.keys()) take(w, study.optJSONObject(w) ?: JSONObject(), false)
            }
            persist()
        }
        return added
    }

    /**
     * Anki text import (File > Import): tab separated, HTML allowed, Basic note type.
     * Front is the word, back its reading, meaning and the sentence it came from.
     */
    fun anki(): String {
        fun esc(x: String) = x.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace("\t", " ").replace("\n", " ")
        val sb = StringBuilder("#separator:tab\n#html:true\n#notetype:Basic\n#deck:Subtwin\n#columns:Front\tBack\tTags\n#tags column:3\n")
        for (w in all()) {
            val back = buildList {
                if (w.reading.isNotBlank()) add("<div style=\"font-size:1.4em\">${esc(w.reading)}</div>")
                if (w.translation.isNotBlank()) add("<div>${esc(w.translation)}</div>")
                if (w.ctx.isNotBlank()) add("<div style=\"margin-top:.8em\"><i>${esc(w.ctx)}</i></div>")
                if (w.ctxTr.isNotBlank()) add("<div style=\"opacity:.75\">${esc(w.ctxTr)}</div>")
            }.joinToString("")
            val tags = "subtwin " + w.lang.substringBefore('-').lowercase() + if (w.known) " known" else " study"
            sb.append("<div style=\"font-size:2.4em\">${esc(w.word)}</div>").append('\t').append(back).append('\t').append(tags).append('\n')
        }
        return sb.toString()
    }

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
