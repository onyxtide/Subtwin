package app.subtwin

import android.content.Context
import android.content.SharedPreferences

/**
 * All settings in one place. Keys stay on the phone in app-private storage
 * (backup disabled in the manifest), the same rule as the extension's Options page.
 */
class Prefs(ctx: Context) {
    private val p: SharedPreferences = ctx.applicationContext.getSharedPreferences("subtwin", Context.MODE_PRIVATE)

    data class Pair(val learn: String, val mine: String) {
        override fun toString() = "$learn>$mine"

        companion object {
            fun parse(s: String): Pair? {
                val a = s.split('>')
                return if (a.size == 2 && a[0].isNotBlank() && a[1].isNotBlank()) Pair(a[0], a[1]) else null
            }
        }
    }

    // ---- language pairs: what you learn > your language ----
    var pairs: List<Pair>
        get() = (p.getString("pairs", null) ?: defaultPairs()).split(';').mapNotNull { Pair.parse(it) }
            .ifEmpty { defaultPairs().split(';').mapNotNull { Pair.parse(it) } }
        set(v) = p.edit().putString("pairs", v.joinToString(";")).apply()

    /**
     * First-run pairs from the phone's language: English and Spanish into it
     * (Spanish and Chinese when the phone is in English).
     */
    private fun defaultPairs(): String {
        val device = java.util.Locale.getDefault().language
        val mine = Langs.ALL.firstOrNull { Langs.same(it.code, device) }?.code ?: "en"
        return listOf("en", "es", "zh-CN").filter { !Langs.same(it, mine) }.take(2).joinToString(";") { "$it>$mine" }
    }

    init {
        // Save the pairs once. Earlier versions used fixed pairs without saving them:
        // keep those for anyone who already used the app, so an update never changes
        // their languages. A fresh install gets pairs from the phone's language.
        if (!p.contains("pairs")) {
            p.edit().putString("pairs", if (p.all.isEmpty()) defaultPairs() else "zh-CN>el;es>el").apply()
        }
    }

    var activePair: Int
        get() = p.getInt("activePair", 0).coerceIn(0, pairs.size - 1)
        set(v) = p.edit().putInt("activePair", v).apply()

    val pair: Pair get() = pairs[activePair]

    // ---- what the overlay shows ----
    var enabled: Boolean
        get() = p.getBoolean("enabled", true)
        set(v) = p.edit().putBoolean("enabled", v).apply()
    var showLearn: Boolean
        get() = p.getBoolean("showLearn", true)
        set(v) = p.edit().putBoolean("showLearn", v).apply()
    var showMine: Boolean
        get() = p.getBoolean("showMine", true)
        set(v) = p.edit().putBoolean("showMine", v).apply()
    var showReading: Boolean
        get() = p.getBoolean("showReading", true)
        set(v) = p.edit().putBoolean("showReading", v).apply()
    /** Pinyin / romanization only above words you have not marked as known. */
    var readingUnknownOnly: Boolean
        get() = p.getBoolean("readingUnknownOnly", true)
        set(v) = p.edit().putBoolean("readingUnknownOnly", v).apply()
    var textSize: Int
        get() = p.getInt("textSize", 18)
        set(v) = p.edit().putInt("textSize", v).apply()

    /** Grey status line on the panel: what Subtwin sees (player, controls, OCR). */
    var diag: Boolean
        // Off by default since 0.6.1: OCR works on the tested phones, and the line
        // made the panel taller (and was itself read by OCR). Settings can turn it on.
        get() = p.getBoolean("diag", false)
        set(v) = p.edit().putBoolean("diag", v).apply()

    /** Chinese tone colours: "off", "pinyin" (the pinyin only) or "both" (pinyin and characters). */
    var toneColors: String
        get() = p.getString("toneColors", "off") ?: "off"
        set(v) = p.edit().putString("toneColors", v).apply()
    /** Active recall: your-language line hidden until you tap it, hidden again on the next line. */
    var blurNative: Boolean
        get() = p.getBoolean("blurNative", false)
        set(v) = p.edit().putBoolean("blurNative", v).apply()
    /**
     * Subtitles in neither of your languages (only English while you learn Chinese):
     * true = your-language line translated from them (two translations per line),
     * false = the subtitle text itself under the learning line. The extension's
     * thirdLine "native" / "original"; on by default there too.
     */
    var thirdNative: Boolean
        get() = p.getBoolean("thirdNative", true)
        set(v) = p.edit().putBoolean("thirdNative", v).apply()
    /** Switch to the saved pair whose learning language the subtitles are in. */
    var pairAuto: Boolean
        get() = p.getBoolean("pairAuto", true)
        set(v) = p.edit().putBoolean("pairAuto", v).apply()

    /** Panel background opacity in percent (0 = text only, with a shadow). */
    /** Panel width in percent of the screen width (pinch the panel, or Settings). */
    var panelWidth: Int
        get() = p.getInt("panelWidth", 92)
        set(v) = p.edit().putInt("panelWidth", v.coerceIn(40, 100)).apply()

    var bgOpacity: Int
        get() = p.getInt("bgOpacity", 85)
        set(v) = p.edit().putInt("bgOpacity", v.coerceIn(0, 100)).apply()

    fun overlayY(landscape: Boolean) = p.getInt(if (landscape) "oyL" else "oyP", -1)
    fun setOverlayY(landscape: Boolean, y: Int) = p.edit().putInt(if (landscape) "oyL" else "oyP", y).apply()
    fun resetOverlayY() = p.edit().remove("oyL").remove("oyP").apply()

    // ---- translation ----
    var trProvider: String
        get() = p.getString("trProvider", "google") ?: "google"
        set(v) = p.edit().putString("trProvider", v).apply()
    /** AI model used for word cards and "explain", may differ from the line translator. */
    var aiProvider: String
        get() = p.getString("aiProvider", "") ?: ""
        set(v) = p.edit().putString("aiProvider", v).apply()

    fun key(id: String) = p.getString("key_$id", "") ?: ""
    fun setKey(id: String, v: String) = p.edit().putString("key_$id", v.trim()).apply()
    fun model(id: String) = p.getString("model_$id", "") ?: ""
    fun setModel(id: String, v: String) = p.edit().putString("model_$id", v.trim()).apply()
    fun baseUrl(id: String) = p.getString("base_$id", "") ?: ""
    fun setBaseUrl(id: String, v: String) = p.edit().putString("base_$id", v.trim().trimEnd('/')).apply()
    fun voice(id: String) = p.getString("voice_$id", "") ?: ""
    fun setVoice(id: String, v: String) = p.edit().putString("voice_$id", v.trim()).apply()

    // ---- Spoken Captions ----
    var ttsOn: Boolean
        get() = p.getBoolean("ttsOn", false)
        set(v) = p.edit().putBoolean("ttsOn", v).apply()
    var ttsProvider: String
        get() = p.getString("ttsProvider", "phone") ?: "phone"
        set(v) = p.edit().putString("ttsProvider", v).apply()
    /** "learn" reads the learning-language line, "mine" reads your language. */
    var ttsRead: String
        get() = p.getString("ttsRead", "learn") ?: "learn"
        set(v) = p.edit().putString("ttsRead", v).apply()
    /** Lower the video's sound while the voice speaks (Android audio focus ducking). */
    var duck: Boolean
        get() = p.getBoolean("duck", true)
        set(v) = p.edit().putBoolean("duck", v).apply()
    /** Say a word out loud when you tap it (the phone's answer to hovering). */
    var tapSpeak: Boolean
        get() = p.getBoolean("tapSpeak", true)
        set(v) = p.edit().putBoolean("tapSpeak", v).apply()
    /** 0 = follow the video's speed when the app shows it, otherwise a fixed rate. */
    var fixedSpeed: Float
        get() = p.getFloat("fixedSpeed", 0f)
        set(v) = p.edit().putFloat("fixedSpeed", v).apply()
}
