package app.subtwin

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.PlaybackParams
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.concurrent.Executors

/**
 * Spoken Captions and tap-to-hear. Speaks with the phone's own voices (free) or a
 * cloud voice from Settings, always at [speed] (the video's speed when known).
 * Plays on the media stream, so the volume keys control it, and asks Android to
 * lower the video's sound while it speaks (audio focus with ducking).
 */
class Speaker(private val ctx: Context, private val prefs: Prefs) {
    private val worker = Executors.newSingleThreadExecutor()
    private val lock = Any()
    private var phone: TextToSpeech? = null
    @Volatile private var phoneReady = false
    private var player: MediaPlayer? = null
    private var playerFile: File? = null
    @Volatile private var generation = 0
    /** The cloud request of the line being fetched: called off when the next line comes. */
    @Volatile private var call: Net.Call? = null
    /** A single word (a tapped word) is what is being said, not a line of the video. */
    @Volatile private var wordMode = false
    private val warnedLangs = HashSet<String>()
    private val audioCache = object : LinkedHashMap<String, ByteArray>(32, 0.75f, true) {
        override fun removeEldestEntry(e: MutableMap.MutableEntry<String, ByteArray>?) = size > 40
    }
    var onError: ((String) -> Unit)? = null
    /**
     * When a cloud voice fails, the phone's own voice says the line instead, and keeps
     * standing in for a while (1 min, doubling up to 10) before the cloud voice is
     * tried again. The setting itself never changes. Off for the Test button in
     * Settings, which must show the provider's real error.
     */
    var fallback: Boolean = true
    @Volatile private var cloudRestUntil = 0L
    @Volatile private var cloudRestMs = 60_000L
    /** The service, voice and key that is resting. */
    @Volatile private var cloudRestFor = ""
    /** Said once per rest: "<provider> failed, the phone's voice stands in". */
    var fallbackNote: String = "%1\$s did not answer (%2\$s). Your phone's voice reads for now; Subtwin tries %1\$s again in a minute."

    init {
        // Clips left behind by an earlier run (the app was stopped mid-line).
        worker.execute { ctx.cacheDir.listFiles { f -> f.name.startsWith("say-") }?.forEach { it.delete() } }
    }

    private val attrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    // ---- ducking: Android lowers Netflix / YouTube / Crunchyroll while we hold focus ----
    private val audio = ctx.getSystemService(AudioManager::class.java)
    private val focusReq = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        .setAudioAttributes(attrs)
        .setOnAudioFocusChangeListener { }
        .build()
    private var hasFocus = false

    private fun takeFocus() {
        if (!prefs.duck) return
        synchronized(focusReq) {
            if (!hasFocus) hasFocus = audio?.requestAudioFocus(focusReq) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        }
    }

    private fun dropFocus() {
        synchronized(focusReq) {
            if (hasFocus) audio?.abandonAudioFocusRequest(focusReq)
            hasFocus = false
        }
    }

    /** Gives the sound back to the video only when the clip that ended is still the latest. */
    private fun dropFocusIfCurrent(gen: Int) {
        if (gen == generation) dropFocus()
    }

    @Volatile private var phoneFailed = false

    private fun ensurePhone() {
        // An engine that did not start (being updated, just installed) is asked again.
        if (phoneFailed) {
            runCatching { phone?.shutdown() }
            phone = null
            phoneReady = false
        }
        if (phone == null) {
            phoneFailed = false
            phone = TextToSpeech(ctx.applicationContext) {
                phoneReady = it == TextToSpeech.SUCCESS
                phoneFailed = !phoneReady
            }.also {
                it.setAudioAttributes(attrs)
                it.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    private fun gen(id: String?) = id?.substringAfter("subtwin-", "")?.toIntOrNull() ?: -1
                    override fun onStart(id: String?) {}
                    override fun onDone(id: String?) = dropFocusIfCurrent(gen(id))
                    @Deprecated("Deprecated in Java")
                    override fun onError(id: String?) = dropFocusIfCurrent(gen(id))
                    override fun onError(id: String?, code: Int) = dropFocusIfCurrent(gen(id))
                })
            }
        }
    }

    /** Our own voice is speaking now (so the "music active" Android reports may be us). */
    val speaking: Boolean
        get() = synchronized(lock) { player?.let { runCatching { it.isPlaying }.getOrDefault(false) } ?: false } ||
            (phone?.isSpeaking == true)

    /** One of the video's lines is being read (Spoken Captions), so the video is playing. */
    val speakingLine: Boolean get() = speaking && !wordMode

    /** Stops speaking and gives the sound back to the video. */
    fun stop() {
        halt()
        dropFocus()
    }

    /** Stops the current clip but keeps audio focus: a new line follows at once. */
    private fun halt() {
        generation++
        synchronized(lock) {
            call?.cancel()
            call = null
            player?.let {
                try {
                    it.stop()
                } catch (_: Exception) {
                }
                it.release()
            }
            player = null
            // A clip stopped early never reaches its completion listener: delete its file here.
            playerFile?.delete()
            playerFile = null
        }
        phone?.stop()
    }

    fun shutdown() {
        stop()
        phone?.shutdown()
        phone = null
        worker.shutdownNow()
    }

    /** TTS engines know Hebrew as "he" and Cantonese as "zh-HK". */
    private fun locale(lang: String): Locale = when (lang.lowercase()) {
        "iw" -> Locale.forLanguageTag("he")
        "no" -> Locale.forLanguageTag("nb-NO")
        "yue" -> Locale.forLanguageTag("zh-HK")
        else -> Locale.forLanguageTag(lang)
    }

    private fun runWorker(block: () -> Unit) {
        if (worker.isShutdown) return
        try {
            worker.execute(block)
        } catch (_: java.util.concurrent.RejectedExecutionException) {
        }
    }

    /** One word (a tapped word, the word list): the word voice when one is set. */
    fun speakWord(text: String, lang: String, speed: Float = 0.9f) {
        val id = prefs.wordTts
        if (id.isBlank()) speak(text, lang, speed, isWord = true)
        else speak(text, lang, speed, id, prefs.wordVoice.trim(), isWord = true)
    }

    /** Speaks [text] in [lang]. A new call interrupts the previous one. */
    fun speak(
        text: String,
        lang: String,
        speed: Float,
        providerId: String = prefs.ttsProvider,
        voiceOverride: String = "",
        isWord: Boolean = false,
    ) {
        if (text.isBlank() || worker.isShutdown) return
        halt()
        wordMode = isWord
        val gen = generation
        val rate = speed.coerceIn(0.5f, 2f)
        var p = Providers.tts(providerId)
        // Another service, voice or key than the one that failed: it has not failed yet.
        // (A corrected key was not tried for up to ten minutes.)
        val who = "${p.id}|${prefs.model(p.id)}|${voiceOverride.ifBlank { prefs.voice(p.id) }}|${prefs.account(p.id)}"
        // A cloud voice that failed a moment ago: the phone's voice until its rest is over.
        if (p.kind != "phone" && fallback && who == cloudRestFor && System.currentTimeMillis() < cloudRestUntil) p = Providers.tts("phone")
        if (p.kind == "phone") {
            ensurePhone()
            val go = go@{
                val tts = phone ?: return@go
                val r = tts.setLanguage(locale(lang))
                if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                    dropFocusIfCurrent(gen)
                    if (!fallback || synchronized(warnedLangs) { warnedLangs.add(lang) }) {
                        onError?.invoke(ctx.getString(R.string.no_phone_voice, Langs.get(lang)?.native ?: lang))
                    }
                    return@go
                }
                tts.setSpeechRate(rate)
                takeFocus()
                if (tts.speak(text, TextToSpeech.QUEUE_FLUSH, Bundle(), "subtwin-$gen") != TextToSpeech.SUCCESS) dropFocusIfCurrent(gen)
            }
            if (phoneReady) go() else runWorker {
                // First use: give the engine a moment to start.
                try {
                    repeat(30) { if (!phoneReady && !phoneFailed && gen == generation) Thread.sleep(100) }
                } catch (_: InterruptedException) {
                    return@runWorker
                }
                if (gen == generation && phoneReady) go() else {
                    dropFocusIfCurrent(gen)
                    if (gen == generation) onError?.invoke(ctx.getString(R.string.voice_not_started))
                }
            }
            return
        }
        runWorker {
            // Lines wait here one behind the other: one that is already over is not fetched
            // (and not paid for), and the one being fetched is called off, or a slow voice
            // fell further behind the video with every line.
            val mine = Net.Call()
            synchronized(lock) {
                if (gen != generation) return@runWorker
                call = mine
            }
            Net.current.set(mine)
            try {
                val key = "${p.id}|${prefs.model(p.id)}|${voiceOverride.ifBlank { prefs.voice(p.id) }}|${prefs.baseUrl(p.id)}|$lang|$text"
                val bytes = synchronized(audioCache) { audioCache[key] } ?: synth(p, text, lang, voiceOverride).also {
                    synchronized(audioCache) { audioCache[key] = it }
                }
                if (gen != generation) return@runWorker
                play(bytes, rate, gen)
            } catch (e: Exception) {
                dropFocusIfCurrent(gen)
                if (gen != generation) return@runWorker
                if (!fallback) {
                    onError?.invoke("${p.name}: ${e.message}")
                    return@runWorker
                }
                // Mario: a voice that does not work falls back to the phone's own voices.
                if (who != cloudRestFor) cloudRestMs = 60_000L
                cloudRestFor = who
                cloudRestUntil = System.currentTimeMillis() + cloudRestMs
                cloudRestMs = (cloudRestMs * 2).coerceAtMost(10 * 60_000L)
                onError?.invoke(String.format(fallbackNote, p.name, (e.message ?: "error").take(80)))
                speak(text, lang, speed, "phone", isWord = isWord)
                return@runWorker
            } finally {
                synchronized(lock) { if (call === mine) call = null }
                Net.current.remove()
            }
            // The cloud voice answered: next failure starts over at one minute.
            cloudRestMs = 60_000L
        }
    }

    private fun synth(p: Providers.Tts, text: String, lang: String, voiceOverride: String = ""): ByteArray {
        val key = prefs.keyFor(p.id)
        if (p.needsKey && key.isBlank()) throw IllegalStateException("add your key in Settings")
        val model = prefs.model(p.id).ifBlank { p.defaultModel }
        val voice = voiceOverride.ifBlank { prefs.voice(p.id) }.ifBlank { p.defaultVoice }
        val base = Net.cleanBase(prefs.baseUrl(p.id)).ifBlank { p.baseUrl }
        return when (p.kind) {
            "openai-speech" -> {
                require(base.isNotBlank()) { "set the server address in Settings" }
                val h = mutableMapOf<String, String>()
                if (key.isNotBlank()) h["Authorization"] = "Bearer $key"
                h["Content-Type"] = "application/json"
                val body = JSONObject().put("model", model).put("voice", voice).put("input", text)
                    .put("response_format", "mp3")
                Net.request("$base/audio/speech", "POST", h, body.toString().toByteArray(), 20000)
            }
            "grok-tts" -> {
                val body = JSONObject().put("text", text).put("voice_id", voice).put("language", grokLang(lang))
                    .put("output_format", JSONObject().put("codec", "mp3").put("sample_rate", 24000).put("bit_rate", 128000))
                Net.request(
                    "$base/v1/tts", "POST",
                    mapOf("Authorization" to "Bearer $key", "Content-Type" to "application/json"), body.toString().toByteArray(), 20000
                )
            }
            "elevenlabs" -> {
                val v = voice.ifBlank { elevenDefault(key) }
                val body = JSONObject().put("text", text).put("model_id", model)
                Net.request(
                    "$base/v1/text-to-speech/$v?output_format=mp3_44100_128", "POST",
                    mapOf("xi-api-key" to key, "Content-Type" to "application/json"), body.toString().toByteArray(), 20000
                )
            }
            "gemini-tts" -> geminiTts(base, key, model, voice, text)
            "google-tts" -> googleTts(base, key, voice, text, lang)
            "azure-speech" -> azureTts(prefs.baseUrl(p.id), key, voice, text, lang)
            "qwen-tts" -> qwenTts(base, key, model, voice, text, lang)
            "speechify" -> {
                // Answers JSON with base64 audio_data. One voice speaks every language,
                // routed by "language".
                val body = JSONObject().put("input", text).put("voice_id", voice).put("model", model).put("audio_format", "mp3")
                speechifyLang(lang)?.let { body.put("language", it) }
                val res = JSONObject(String(Net.request(
                    "$base/v1/audio/speech", "POST",
                    mapOf("Authorization" to "Bearer $key", "Content-Type" to "application/json"), body.toString().toByteArray(), 20000
                ), Charsets.UTF_8))
                val b64 = res.str("audio_data")
                if (b64.isBlank()) throw IllegalStateException("no audio")
                Base64.decode(b64, Base64.DEFAULT)
            }
            "fish-audio" -> {
                // The model rides in a header; the voice is a library model id (reference_id).
                val body = JSONObject().put("text", text).put("format", "mp3")
                if (voice.isNotBlank()) body.put("reference_id", voice)
                Net.request(
                    "$base/v1/tts", "POST",
                    mapOf("Authorization" to "Bearer $key", "Content-Type" to "application/json", "model" to model),
                    body.toString().toByteArray(), 20000
                )
            }
            "soniox" -> {
                // Every voice speaks every language, but the language of the text is required.
                val body = JSONObject().put("text", text).put("model", model).put("language", langKey(lang).substringBefore('-').ifBlank { "en" }
                    .let { mapOf("iw" to "he", "fil" to "tl", "no" to "nb")[it] ?: it })
                    .put("voice", voice).put("audio_format", "mp3")
                Net.request(
                    "$base/tts", "POST",
                    mapOf("Authorization" to "Bearer $key", "Content-Type" to "application/json"), body.toString().toByteArray(), 20000
                )
            }
            else -> throw IllegalStateException("unsupported voice provider")
        }
    }

    /**
     * Gemini TTS through the Interactions API, like the extension: one voice reads
     * every language. The answer is WAV bytes, or JSON carrying base64 audio (WAV,
     * or raw 16-bit PCM whose rate is in the mime type). Always returns WAV.
     */
    private fun geminiTts(base: String, key: String, model: String, voice: String, text: String): ByteArray {
        val content = JSONArray().put(JSONObject().put("type", "text").put("text", text))
        val body = JSONObject()
            .put("model", model)
            .put("input", JSONArray().put(JSONObject().put("type", "user_input").put("content", content)))
            .put("response_format", JSONObject().put("type", "audio").put("mime_type", "audio/wav"))
            .put("generation_config", JSONObject().put("speech_config", JSONArray().put(JSONObject().put("voice", voice))))
        val raw = Net.request(
            "$base/interactions", "POST",
            mapOf("x-goog-api-key" to key, "Content-Type" to "application/json"), body.toString().toByteArray(), 25000
        )
        if (isWav(raw)) return raw
        val json = try {
            JSONObject(String(raw, Charsets.UTF_8))
        } catch (_: Exception) {
            throw IllegalStateException("Gemini sent no audio")
        }
        var found: kotlin.Pair<String, String>? = null
        fun walk(o: Any?, depth: Int) {
            if (found != null || depth > 8) return
            when (o) {
                is JSONObject -> {
                    val data = o.str("data")
                    val mime = o.str("mimeType").ifBlank { o.str("mime_type") }
                    if (data.length > 100 && (mime.startsWith("audio") || mime.isEmpty())) {
                        found = data to mime
                        return
                    }
                    for (k in o.keys()) walk(o.opt(k), depth + 1)
                }
                is JSONArray -> for (i in 0 until o.length()) walk(o.opt(i), depth + 1)
            }
        }
        walk(json, 0)
        val (b64, mime) = found ?: throw IllegalStateException("Gemini sent no audio")
        val bytes = Base64.decode(b64, Base64.DEFAULT)
        if (isWav(bytes)) return bytes
        val rate = Regex("rate=(\\d+)").find(mime)?.groupValues?.get(1)?.toIntOrNull() ?: 24000
        return wavFromPcm(bytes, rate)
    }

    private fun isWav(b: ByteArray) = b.size > 12 && b[0] == 'R'.code.toByte() && b[1] == 'I'.code.toByte() &&
        b[2] == 'F'.code.toByte() && b[3] == 'F'.code.toByte()

    private fun wavFromPcm(pcm: ByteArray, rate: Int): ByteArray {
        val n = pcm.size - pcm.size % 2
        val h = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        h.put("RIFF".toByteArray()).putInt(36 + n).put("WAVE".toByteArray())
        h.put("fmt ".toByteArray()).putInt(16).putShort(1).putShort(1).putInt(rate).putInt(rate * 2).putShort(2).putShort(16)
        h.put("data".toByteArray()).putInt(n)
        val out = ByteArrayOutputStream(44 + n)
        out.write(h.array())
        out.write(pcm, 0, n)
        return out.toByteArray()
    }

    // ---- Google Cloud TTS (Chirp 3 HD) ----
    /** Our language codes onto the Chirp 3 HD locales (the extension's GOOGLE_TTS_LANG). */
    private val GOOGLE_TTS_LANG = mapOf(
        "en" to "en-US", "de" to "de-DE", "es" to "es-ES", "fr" to "fr-FR", "it" to "it-IT", "ja" to "ja-JP", "ko" to "ko-KR",
        "nl" to "nl-NL", "pl" to "pl-PL", "pt" to "pt-BR", "ru" to "ru-RU", "th" to "th-TH", "tr" to "tr-TR", "vi" to "vi-VN",
        "id" to "id-ID", "hi" to "hi-IN", "ar" to "ar-XA", "uk" to "uk-UA", "sw" to "sw-KE", "bn" to "bn-IN", "mr" to "mr-IN",
        "ta" to "ta-IN", "te" to "te-IN", "ur" to "ur-IN", "sv" to "sv-SE", "da" to "da-DK", "no" to "nb-NO", "fi" to "fi-FI",
        "cs" to "cs-CZ", "el" to "el-GR", "hu" to "hu-HU", "ro" to "ro-RO", "bg" to "bg-BG", "sk" to "sk-SK", "sl" to "sl-SI",
        "hr" to "hr-HR", "sr" to "sr-RS", "lt" to "lt-LT", "lv" to "lv-LV", "et" to "et-EE", "iw" to "he-IL",
        "zh-CN" to "cmn-CN", "zh-TW" to "cmn-CN", "gu" to "gu-IN", "kn" to "kn-IN", "ml" to "ml-IN", "pa" to "pa-IN", "yue" to "yue-HK",
    )

    /** Any language tag onto the tables' keys: zh-Hant > zh-TW, he > iw, nb > no. */
    private fun langKey(code: String): String {
        val l = code.trim().replace('_', '-').lowercase(Locale.ROOT)
        if (l.isEmpty()) return ""
        if (Regex("^(zh|cmn)(-|$)").containsMatchIn(l)) return if (Regex("hant|-tw|-hk|-mo").containsMatchIn(l)) "zh-TW" else "zh-CN"
        val b = l.substringBefore('-')
        return mapOf("he" to "iw", "nb" to "no", "nn" to "no", "tl" to "fil", "in" to "id", "ji" to "yi")[b] ?: b
    }

    /** Grok Voice's languages (the extension's GROK_TTS_LANG); any other is left to its own detection. */
    private fun grokLang(lang: String): String = when (val k = langKey(lang)) {
        "zh-CN", "zh-TW" -> "zh"
        "ar" -> "ar-SA"
        "pt" -> if (lang.equals("pt-PT", true)) "pt-PT" else "pt-BR"
        "es" -> "es-ES"
        "en", "bn", "fr", "de", "hi", "id", "it", "ja", "ko", "ru", "tr", "vi" -> k
        else -> "auto"
    }

    /** Speechify's language field: zh-CN / zh-TW, else the Chirp locale (ar-XA > ar-SA). */
    private fun speechifyLang(lang: String): String? {
        val k = langKey(lang)
        if (k.startsWith("zh-")) return k
        return GOOGLE_TTS_LANG[k]?.let { if (it == "ar-XA") "ar-SA" else it }
    }

    private fun googleTts(base: String, key: String, voice: String, text: String, lang: String): ByteArray {
        val locale = GOOGLE_TTS_LANG[langKey(lang)] ?: throw IllegalStateException("no Chirp 3 voice for ${Langs.en(lang)}")
        // A full name made for this language is used as it is; a family name ("Kore")
        // gets the language in front, so one pick follows every language.
        val carried = Regex("^([a-z]{2,3}-[A-Z]{2})-").find(voice)?.groupValues?.get(1)
        val name = when {
            carried == locale -> voice
            // A full name made for another language: the same voice family in this one.
            carried != null -> "$locale-Chirp3-HD-${voice.substringAfterLast('-').ifBlank { "Kore" }}"
            else -> "$locale-Chirp3-HD-${voice.ifBlank { "Kore" }}"
        }
        val body = JSONObject()
            .put("input", JSONObject().put("text", text))
            .put("voice", JSONObject().put("languageCode", locale).put("name", name))
            .put("audioConfig", JSONObject().put("audioEncoding", "MP3"))
        val res = JSONObject(
            String(
                Net.request(
                    "$base/v1/text:synthesize", "POST",
                    mapOf("X-Goog-Api-Key" to key, "Content-Type" to "application/json"), body.toString().toByteArray(), 20000
                ), Charsets.UTF_8
            )
        )
        return Base64.decode(res.getString("audioContent"), Base64.DEFAULT)
    }

    // ---- Azure Speech ----
    private fun azureTts(regionOrHost: String, key: String, voice: String, text: String, lang: String = ""): ByteArray {
        val r = regionOrHost.trim().removePrefix("https://").removePrefix("http://").substringBefore('/')
        require(r.isNotBlank()) { "type your Azure region (for example westeurope) in Settings" }
        val host = if (r.contains('.')) r else "$r.tts.speech.microsoft.com"
        fun esc(x: String) = x.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("'", "&apos;").replace("\"", "&quot;")
        // xml:lang names the document; Multilingual voices follow the language of the text.
        // A multilingual voice reads in the language of <lang>, so it is the line's.
        val v = voice.ifBlank { "en-US-AvaMultilingualNeural" }
        val tag = speechifyLang(lang) ?: Regex("^([a-z]{2,3}-[A-Z]{2})-").find(v)?.groupValues?.get(1) ?: "en-US"
        val inner = if (v.contains("Multilingual") && lang.isNotBlank()) "<lang xml:lang='${esc(tag)}'>${esc(text)}</lang>" else esc(text)
        val ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${esc(tag)}'><voice name='${esc(v)}'>$inner</voice></speak>"
        return Net.request(
            "https://$host/cognitiveservices/v1", "POST",
            mapOf(
                "Ocp-Apim-Subscription-Key" to key,
                "Content-Type" to "application/ssml+xml",
                "X-Microsoft-OutputFormat" to "audio-24khz-48kbitrate-mono-mp3",
                "User-Agent" to "Subtwin",
            ),
            ssml.toByteArray(), 20000
        )
    }

    // ---- Alibaba Qwen-TTS ----
    private val QWEN_TTS_LANGS = setOf("zh-CN", "zh-TW", "en", "fr", "de", "ru", "it", "es", "pt", "ja", "ko")

    private fun qwenTts(base: String, key: String, model: String, voice: String, text: String, lang: String): ByteArray {
        if (langKey(lang) !in QWEN_TTS_LANGS) throw IllegalStateException("Qwen-TTS has no voice for ${Langs.en(lang)}")
        // qwen3-tts-flash refuses more than 600 characters: cut at a sentence end.
        var t = text
        if (t.length > 600) {
            val cut = t.substring(0, 600)
            val end = cut.indexOfLast { it in "。！？.!?；;，," }
            t = if (end > 200) cut.substring(0, end + 1) else cut
        }
        val body = JSONObject().put("model", model.ifBlank { "qwen3-tts-flash" })
            .put("input", JSONObject().put("text", t).put("voice", voice.ifBlank { "Cherry" }))
        val res = JSONObject(
            String(
                Net.request(
                    "$base/api/v1/services/aigc/multimodal-generation/generation", "POST",
                    mapOf("Authorization" to "Bearer $key", "Content-Type" to "application/json"), body.toString().toByteArray(), 30000
                ), Charsets.UTF_8
            )
        )
        val audio = res.optJSONObject("output")?.optJSONObject("audio")
        audio?.str("data")?.takeIf { it.isNotBlank() }?.let { return wavFromPcm(Base64.decode(it, Base64.DEFAULT), 24000) }
        val url = audio?.str("url").orEmpty()
        if (url.isBlank()) throw IllegalStateException(res.str("message").ifBlank { "Qwen-TTS returned no audio" })
        return Net.request(url, timeoutMs = 20000)
    }

    /** No voice picked: the account's first voice, looked up once per key, not before every line. */
    private var elevenFirst: kotlin.Pair<String, String>? = null
    private fun elevenDefault(key: String): String {
        elevenFirst?.let { if (it.first == key) return it.second }
        val v = elevenVoices(key).firstOrNull()?.first ?: throw IllegalStateException("no voices on this account. Pick one in Settings")
        elevenFirst = key to v
        return v
    }

    /** ElevenLabs voices on the user's account: (id, name). */
    fun elevenVoices(key: String): List<kotlin.Pair<String, String>> {
        val res = JSONObject(String(Net.request("https://api.elevenlabs.io/v1/voices", headers = mapOf("xi-api-key" to key)), Charsets.UTF_8))
        val a = res.getJSONArray("voices")
        return (0 until a.length()).map { a.getJSONObject(it).let { o -> o.getString("voice_id") to o.str("name") } }
    }

    /** MP3 or WAV through MediaPlayer, at [rate]. Each clip gets its own file. */
    private fun play(bytes: ByteArray, rate: Float, gen: Int) {
        if (bytes.isEmpty()) throw IllegalStateException("empty audio")
        val f = File(ctx.cacheDir, "say-$gen" + if (isWav(bytes)) ".wav" else ".mp3")
        f.writeBytes(bytes)
        val mp = MediaPlayer()
        try {
            mp.setAudioAttributes(attrs)
            mp.setDataSource(f.absolutePath)
            mp.prepare()
        } catch (e: Exception) {
            mp.release()
            f.delete()
            throw e
        }
        val done = { m: MediaPlayer ->
            synchronized(lock) {
                if (player == m) {
                    player = null
                    playerFile = null
                }
            }
            m.release()
            f.delete()
            dropFocusIfCurrent(gen)
        }
        mp.setOnCompletionListener { done(it) }
        mp.setOnErrorListener { m, _, _ -> done(m); true }
        synchronized(lock) {
            if (gen != generation) {
                mp.release()
                f.delete()
                return
            }
            player = mp
            playerFile = f
            takeFocus()
            // Setting a speed on a prepared player starts it, so only now, after the
            // generation check and with focus taken.
            if (rate != 1f) runCatching { mp.playbackParams = PlaybackParams().setSpeed(rate) }
            if (!mp.isPlaying) mp.start()
        }
    }
}
