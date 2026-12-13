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
    @Volatile private var generation = 0
    private val warnedLangs = HashSet<String>()
    private val audioCache = object : LinkedHashMap<String, ByteArray>(32, 0.75f, true) {
        override fun removeEldestEntry(e: MutableMap.MutableEntry<String, ByteArray>?) = size > 40
    }
    var onError: ((String) -> Unit)? = null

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

    private fun ensurePhone() {
        if (phone == null) {
            phone = TextToSpeech(ctx.applicationContext) { phoneReady = it == TextToSpeech.SUCCESS }.also {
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

    /** Stops speaking and gives the sound back to the video. */
    fun stop() {
        halt()
        dropFocus()
    }

    /** Stops the current clip but keeps audio focus: a new line follows at once. */
    private fun halt() {
        generation++
        phone?.stop()
        synchronized(lock) {
            player?.let {
                try {
                    it.stop()
                } catch (_: Exception) {
                }
                it.release()
            }
            player = null
        }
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
        "yue" -> Locale.forLanguageTag("zh-HK")
        else -> Locale.forLanguageTag(lang)
    }

    /** Speaks [text] in [lang]. A new call interrupts the previous one. */
    fun speak(text: String, lang: String, speed: Float, providerId: String = prefs.ttsProvider) {
        if (text.isBlank()) return
        halt()
        val gen = generation
        val rate = speed.coerceIn(0.5f, 2f)
        val p = Providers.tts(providerId)
        if (p.kind == "phone") {
            ensurePhone()
            val go = go@{
                val tts = phone ?: return@go
                val r = tts.setLanguage(locale(lang))
                if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                    dropFocusIfCurrent(gen)
                    if (synchronized(warnedLangs) { warnedLangs.add(lang) }) {
                        onError?.invoke("No phone voice for ${Langs.en(lang)}. Add it in Android Settings > Text-to-speech, or pick a cloud voice.")
                    }
                    return@go
                }
                tts.setSpeechRate(rate)
                takeFocus()
                if (tts.speak(text, TextToSpeech.QUEUE_FLUSH, Bundle(), "subtwin-$gen") != TextToSpeech.SUCCESS) dropFocusIfCurrent(gen)
            }
            if (phoneReady) go() else worker.execute {
                // First use: give the engine a moment to start.
                repeat(30) { if (!phoneReady) Thread.sleep(100) }
                if (gen == generation && phoneReady) go() else dropFocusIfCurrent(gen)
            }
            return
        }
        worker.execute {
            try {
                val key = "${p.id}|${prefs.model(p.id)}|${prefs.voice(p.id)}|${prefs.baseUrl(p.id)}|$lang|$text"
                val bytes = synchronized(audioCache) { audioCache[key] } ?: synth(p, text).also {
                    synchronized(audioCache) { audioCache[key] = it }
                }
                if (gen != generation) return@execute
                play(bytes, rate, gen)
            } catch (e: Exception) {
                dropFocusIfCurrent(gen)
                if (gen == generation) onError?.invoke("${p.name}: ${e.message}")
            }
        }
    }

    private fun synth(p: Providers.Tts, text: String): ByteArray {
        val key = prefs.key(p.id)
        if (p.needsKey && key.isBlank()) throw IllegalStateException("add your key in Settings")
        val model = prefs.model(p.id).ifBlank { p.defaultModel }
        val voice = prefs.voice(p.id).ifBlank { p.defaultVoice }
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
            "elevenlabs" -> {
                val v = voice.ifBlank { elevenDefault(key) }
                val body = JSONObject().put("text", text).put("model_id", model)
                Net.request(
                    "$base/v1/text-to-speech/$v?output_format=mp3_44100_128", "POST",
                    mapOf("xi-api-key" to key, "Content-Type" to "application/json"), body.toString().toByteArray(), 20000
                )
            }
            "gemini-tts" -> geminiTts(base, key, model, voice, text)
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
                    val data = o.optString("data")
                    val mime = o.optString("mimeType").ifBlank { o.optString("mime_type") }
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
        return (0 until a.length()).map { a.getJSONObject(it).let { o -> o.getString("voice_id") to o.optString("name") } }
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
            mp.playbackParams = PlaybackParams().setSpeed(rate)
        } catch (e: Exception) {
            mp.release()
            f.delete()
            throw e
        }
        val done = { m: MediaPlayer ->
            synchronized(lock) { if (player == m) player = null }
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
            takeFocus()
            mp.start()
        }
    }
}
