package app.subtwin

import android.content.Context
import org.json.JSONObject

/**
 * HSK 3.0 levels (1 to 6, and 7 for the 7-9 band) of Chinese words, simplified and
 * traditional, from the extension's vendor/hsk/hsk3.json (complete-hsk-vocabulary,
 * MIT). Shown as a badge on the word card.
 */
object Hsk {
    @Volatile private var levels: Map<String, Int>? = null

    fun init(ctx: Context) {
        if (levels != null) return
        synchronized(this) {
            if (levels != null) return
            levels = try {
                val o = JSONObject(ctx.assets.open("hsk3.json").bufferedReader().use { it.readText() })
                val m = HashMap<String, Int>(24000)
                for (k in o.keys()) {
                    val lv = k.toIntOrNull() ?: continue
                    for (w in o.getString(k).split(' ')) if (w.isNotEmpty() && w !in m) m[w] = lv
                }
                m
            } catch (_: Exception) {
                emptyMap()
            }
        }
    }

    /** "HSK 3", "HSK 7-9", or "" for a word outside the list. */
    fun badge(word: String): String = when (val lv = levels?.get(word) ?: 0) {
        0 -> ""
        7 -> "HSK 7-9"
        else -> "HSK $lv"
    }
}
