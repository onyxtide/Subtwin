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
        val loc = java.util.Locale.getDefault()
        val device = loc.language
        val mine = if (device.equals("zh", true) &&
            (loc.script.equals("Hant", true) || loc.country.uppercase() in setOf("TW", "HK", "MO"))) {
            "zh-TW"
        } else {
            Langs.ALL.firstOrNull { Langs.same(it.code, device) }?.code ?: "en"
        }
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
        get() = p.getInt("textSize", 18).coerceIn(12, 40)
        set(v) = p.edit().putInt("textSize", v.coerceIn(12, 40)).apply()

    /**
     * How long a line stays after its subtitle went away, in milliseconds: 0 = gone at
     * once, -1 = until the next line. A translation comes a moment after its subtitle,
     * so without this a short line was gone before it could be read.
     */
    var holdMs: Int
        get() = p.getInt("holdMs", 2000).coerceIn(-1, 10_000)
        set(v) = p.edit().putInt("holdMs", v).apply()
    /** The panel's buttons (Lines, pair, voice) show only for a few seconds after a tap on it. */
    var chipsAuto: Boolean
        get() = p.getBoolean("chipsAuto", false)
        set(v) = p.edit().putBoolean("chipsAuto", v).apply()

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
    /** Video apps Subtwin stays out of (package names): the extension's per-site switch. */
    var appOff: Set<String>
        get() = p.getStringSet("appOff", emptySet())?.toSet() ?: emptySet()
        set(v) = p.edit().putStringSet("appOff", v).apply()
    /**
     * Social apps you turned on (package names, see [Apps.SOCIAL]). Not in the backup: on a
     * new phone you are asked again.
     */
    var socialOn: Set<String>
        get() = p.getStringSet("socialOn", emptySet())?.toSet() ?: emptySet()
        set(v) = p.edit().putStringSet("socialOn", v).apply()
    /** Pause the video while a word card is open, play again when it closes. */
    var cardPause: Boolean
        get() = p.getBoolean("cardPause", false)
        set(v) = p.edit().putBoolean("cardPause", v).apply()
    /** Pause the video after each line, to repeat it (shadowing). */
    var shadowPause: Boolean
        get() = p.getBoolean("shadowPause", false)
        set(v) = p.edit().putBoolean("shadowPause", v).apply()

    // ---- line style (the extension's popup Line style) ----
    /** "default", "cinema", "contrast", "warm" or "custom" once a colour is picked by hand. */
    var stylePreset: String
        get() = p.getString("stylePreset", "default") ?: "default"
        set(v) = p.edit().putString("stylePreset", v).apply()
    var learnColor: Int
        get() = p.getInt("learnColor", 0xFFFFFFFF.toInt())
        set(v) = p.edit().putInt("learnColor", v).apply()
    var mineColor: Int
        get() = p.getInt("mineColor", 0xFFFFD166.toInt())
        set(v) = p.edit().putInt("mineColor", v).apply()
    /** A dark outline around the letters, readable without a background. */
    var outline: Boolean
        get() = p.getBoolean("outline", false)
        set(v) = p.edit().putBoolean("outline", v).apply()
    /** Your language above the learning line instead of below it. */
    var mineOnTop: Boolean
        get() = p.getBoolean("mineOnTop", false)
        set(v) = p.edit().putBoolean("mineOnTop", v).apply()
    /** Font family for the subtitle lines: "" = the phone's default. */
    var font: String
        get() = p.getString("font", "") ?: ""
        set(v) = p.edit().putString("font", v).apply()

    fun applyPreset(id: String) {
        val (learn, mine, op, line) = when (id) {
            "cinema" -> listOf(0xFFFFFFFF.toInt(), 0xFFFFE98A.toInt(), 0, 1)
            "contrast" -> listOf(0xFFFFFFFF.toInt(), 0xFFFFFF00.toInt(), 100, 0)
            "warm" -> listOf(0xFFF3ECE4.toInt(), 0xFFFFC857.toInt(), 72, 0)
            else -> listOf(0xFFFFFFFF.toInt(), 0xFFFFD166.toInt(), 85, 0)
        }
        p.edit().putString("stylePreset", id).putInt("learnColor", learn).putInt("mineColor", mine)
            .putInt("bgOpacity", op).putBoolean("outline", line == 1).apply()
    }

    // ---- backup: settings travel with the words (never keys) ----

    /** Settings the extension also has, under its own names: they go in the backup's "sync". */
    fun extensionSettings(): org.json.JSONObject {
        val o = org.json.JSONObject()
        val arr = org.json.JSONArray()
        pairs.forEach { arr.put(org.json.JSONObject().put("learn", it.learn).put("native", it.mine)) }
        o.put("langPairs", arr).put("learnLang", pair.learn).put("targetLang", pair.mine)
        o.put("pairAuto", pairAuto).put("toneColors", toneColors).put("blurNative", blurNative)
        o.put("pinyinMode", if (!showReading) "off" else if (readingUnknownOnly) "unknown" else "all")
        o.put("thirdLine", if (thirdNative) "native" else "original")
        o.put("ttsEnabled", ttsOn).put("ttsRead", if (ttsRead == "mine") "native" else "learn")
        o.put("cardPause", cardPause).put("shadowPause", shadowPause).put("wordAi", wordAi).put("uiSkin", uiSkin)
        return o
    }

    private val PHONE_ONLY_BOOL = listOf("enabled", "showLearn", "showMine", "diag", "tapSpeak", "duck", "outline", "mineOnTop", "chipsAuto", "standIn")
    private val PHONE_ONLY_INT = listOf("textSize", "panelWidth", "bgOpacity", "learnColor", "mineColor", "holdMs")
    private val PHONE_ONLY_STR = listOf("trProvider", "aiProvider", "ttsProvider", "stylePreset", "font", "wordTts", "wordVoice", "ocrEngine", "ocrScript")

    /** Settings only the phone has: the backup's "android" part (the extension ignores it). */
    fun phoneSettings(): org.json.JSONObject {
        val o = org.json.JSONObject()
        for (k in PHONE_ONLY_BOOL) if (p.contains(k)) o.put(k, p.getBoolean(k, false))
        for (k in PHONE_ONLY_INT) if (p.contains(k)) o.put(k, p.getInt(k, 0))
        for (k in PHONE_ONLY_STR) if (p.contains(k)) o.put(k, p.getString(k, ""))
        o.put("fixedSpeed", fixedSpeed.toDouble()).put("appOff", org.json.JSONArray(appOff.toList()))
        return o
    }

    /** Restores settings from a backup (the phone's or the extension's). Keys are never in it. */
    fun restoreSettings(sync: org.json.JSONObject?, phone: org.json.JSONObject?) {
        if (sync != null) {
            sync.optJSONArray("langPairs")?.let { a ->
                val l = (0 until a.length()).mapNotNull { i ->
                    a.optJSONObject(i)?.let { Pair(it.str("learn"), it.str("native")) }
                }.filter { it.learn.isNotBlank() && it.mine.isNotBlank() && it.learn != it.mine }
                if (l.isNotEmpty()) {
                    pairs = l
                    val cur = Pair(sync.str("learnLang"), sync.str("targetLang"))
                    activePair = l.indexOf(cur).coerceAtLeast(0)
                }
            }
            // No saved pairs (an older extension, or an empty list): its one pair.
            val one = Pair(sync.str("learnLang"), sync.str("targetLang"))
            if (one.learn.isNotBlank() && one.mine.isNotBlank() && one.learn != one.mine && one !in pairs) {
                if ((sync.optJSONArray("langPairs")?.length() ?: 0) == 0) {
                    pairs = listOf(one) + pairs
                    activePair = 0
                }
            }
            if (sync.has("pairAuto")) pairAuto = sync.optBoolean("pairAuto")
            sync.str("toneColors").takeIf { it in listOf("off", "pinyin", "both") }?.let { toneColors = it }
            if (sync.has("blurNative")) blurNative = sync.optBoolean("blurNative")
            when (sync.str("pinyinMode")) {
                "off" -> showReading = false
                "unknown" -> { showReading = true; readingUnknownOnly = true }
                "all" -> { showReading = true; readingUnknownOnly = false }
            }
            when (sync.str("thirdLine")) {
                "native" -> thirdNative = true
                "original" -> thirdNative = false
            }
            if (sync.has("ttsEnabled")) ttsOn = sync.optBoolean("ttsEnabled")
            when (sync.str("ttsRead")) {
                "native" -> ttsRead = "mine"
                "learn" -> ttsRead = "learn"
            }
            if (sync.has("cardPause")) cardPause = sync.optBoolean("cardPause")
            if (sync.has("shadowPause")) shadowPause = sync.optBoolean("shadowPause")
            if (sync.has("wordAi")) wordAi = sync.optBoolean("wordAi")
            sync.str("uiSkin").takeIf { id -> Skins.ALL.any { it.id == id } }?.let { uiSkin = it }
        }
        if (phone != null) {
            val e = p.edit()
            for (k in PHONE_ONLY_BOOL) if (phone.has(k)) e.putBoolean(k, phone.optBoolean(k))
            for (k in PHONE_ONLY_INT) if (phone.has(k)) e.putInt(k, phone.optInt(k))
            for (k in PHONE_ONLY_STR) if (phone.has(k)) e.putString(k, phone.str(k))
            if (phone.has("fixedSpeed")) e.putFloat("fixedSpeed", phone.optDouble("fixedSpeed").toFloat())
            phone.optJSONArray("appOff")?.let { a -> e.putStringSet("appOff", (0 until a.length()).map { a.str(it) }.toSet()) }
            e.apply()
        }
    }

    /** Switch to the saved pair whose learning language the subtitles are in. */
    var pairAuto: Boolean
        get() = p.getBoolean("pairAuto", true)
        set(v) = p.edit().putBoolean("pairAuto", v).apply()

    /** Panel width in percent of the screen width (pinch the panel, or Settings). */
    var panelWidth: Int
        get() = p.getInt("panelWidth", 92).coerceIn(40, 100)
        set(v) = p.edit().putInt("panelWidth", v.coerceIn(40, 100)).apply()

    /** Panel background opacity in percent (0 = text only, with a shadow). */
    var bgOpacity: Int
        get() = p.getInt("bgOpacity", 85).coerceIn(0, 100)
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

    /**
     * When your own translator does not answer, Google Translate may stand in. Off by
     * default: the text goes only to services you picked. (The phone's own translator
     * stands in without asking, since nothing leaves the phone.)
     */
    var standIn: Boolean
        get() = p.getBoolean("standIn", false)
        set(v) = p.edit().putBoolean("standIn", v).apply()

    fun key(id: String) = p.getString("key_$id", "") ?: ""

    /**
     * The other entry of the same company: xAI's one key opens Grok translation and Grok
     * Voice, but it had to be typed in both tabs.
     */
    private val TWIN = mapOf(
        "grok" to "grok-tts", "gemini" to "gemini-tts", "openai" to "openai-tts",
        "grok-tts" to "grok", "gemini-tts" to "gemini", "openai-tts" to "openai",
    )

    /**
     * The provider whose key [id] uses while its own field is empty, or null. Only when both
     * are at the company's own address: a key for a server of yours is never sent elsewhere.
     */
    fun keyFrom(id: String): String? = TWIN[id]?.takeIf { t ->
        key(id).isBlank() && key(t).isNotBlank() && baseUrl(id).isBlank() && baseUrl(t).isBlank()
    }

    /** The key to send: the provider's own, or its twin's. */
    fun keyFor(id: String): String = key(id).ifBlank { keyFrom(id)?.let { key(it) } ?: "" }

    /**
     * What a provider listed when you tapped Load models or Load my voices, as (id, name).
     * It used to live on the screen only, and was gone after a look at another tab or a
     * pause in another app. Kept until the key or the server changes. [kind]: "models" or "voices".
     */
    fun loaded(kind: String, id: String): List<kotlin.Pair<String, String>> = try {
        val o = org.json.JSONObject(p.getString("loaded_${kind}_$id", "") ?: "")
        val a = o.getJSONArray("list")
        if (o.optInt("for") != account(id)) emptyList()
        else (0 until a.length()).map { i -> a.getJSONArray(i).let { it.getString(0) to it.getString(1) } }
    } catch (_: org.json.JSONException) {
        emptyList()
    }

    /** [account]: the one the list was asked with, so a key changed meanwhile does not get the old key's list. */
    fun setLoaded(kind: String, id: String, account: Int, list: List<kotlin.Pair<String, String>>) {
        val a = org.json.JSONArray()
        list.take(500).forEach { a.put(org.json.JSONArray().put(it.first).put(it.second)) }
        p.edit().putString("loaded_${kind}_$id", org.json.JSONObject().put("for", account).put("list", a).toString()).apply()
    }

    /** Which key and server a list belongs to. */
    fun account(id: String): Int = "${keyFor(id)}|${baseUrl(id)}".hashCode()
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
    /** Skin of the app's own screens (the extension's uiSkin). */
    var uiSkin: String
        get() = p.getString("uiSkin", "default") ?: "default"
        set(v) = p.edit().putString("uiSkin", v).apply()
    /** Reading subtitles from the picture: "local" (ML Kit, offline) or "ai" (your AI model). */
    var ocrEngine: String
        get() = p.getString("ocrEngine", "local") ?: "local"
        set(v) = p.edit().putString("ocrEngine", v).apply()
    /** ML Kit model: "auto" (from the language you learn), "zh" (also Latin), "ja", "ko", "deva". */
    var ocrScript: String
        get() = p.getString("ocrScript", "auto") ?: "auto"
        set(v) = p.edit().putString("ocrScript", v).apply()
    /** A read area set by hand for one app and orientation: "l,t,r,b" as parts of the screen, "" = automatic. */
    fun ocrArea(key: String): String = p.getString("ocrArea.$key", "") ?: ""
    fun setOcrArea(key: String, v: String) = p.edit().putString("ocrArea.$key", v).apply()

    /** The voice for single words (tapped words, the word list): "" = the Spoken Captions voice. */
    var wordTts: String
        get() = p.getString("wordTts", "") ?: ""
        set(v) {
            // Each service keeps its own voice for words: the name of one service's voice
            // was sent to the next one, which refused it.
            if (v == wordTts) return
            p.edit().putString("wordVoice_$wordTts", wordVoice).putString("wordVoice", p.getString("wordVoice_$v", "") ?: "")
                .putString("wordTts", v).apply()
        }
    /** A voice name for words only ("" = the one set for that service). */
    var wordVoice: String
        get() = p.getString("wordVoice", "") ?: ""
        set(v) = p.edit().putString("wordVoice", v).apply()
    /** Word cards from your own AI model (the extension's wordAi): reading, meaning, example, roots. */
    var wordAi: Boolean
        get() = p.getBoolean("wordAi", false)
        set(v) = p.edit().putBoolean("wordAi", v).apply()
    /** Say a word out loud when you tap it (the phone's answer to hovering). */
    var tapSpeak: Boolean
        get() = p.getBoolean("tapSpeak", true)
        set(v) = p.edit().putBoolean("tapSpeak", v).apply()
    /** 0 = follow the video's speed when the app shows it, otherwise a fixed rate. */
    var fixedSpeed: Float
        get() = p.getFloat("fixedSpeed", 0f)
        set(v) = p.edit().putFloat("fixedSpeed", v).apply()
}
