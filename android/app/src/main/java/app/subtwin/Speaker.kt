package app.subtwin

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.MediaPlayer
import android.media.PlaybackParams
import android.speech.tts.TextToSpeech
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale
import java.util.concurrent.Executors

/**
 * Spoken Captions and tap-to-hear. Speaks with the phone's own voices (free) or a
 * cloud voice from Settings, always at [speed] (the video's speed when known).
 */
class Speaker(private val ctx: Context, private val prefs: Prefs) {
    private val worker = Executors.newSingleThreadExecutor()
    private var phone: TextToSpeech? = null
    private var phoneReady = false
    private var player: MediaPlayer? = null
    private var track: AudioTrack? = null
    @Volatile private var generation = 0
    private val audioCache = object : LinkedHashMap<String, ByteArray>(32, 0.75f, true) {
        override fun removeEldestEntry(e: MutableMap.MutableEntry<String, ByteArray>?) = size > 40
    }
    var onError: ((String) -> Unit)? = null

    private fun ensurePhone() {
        if (phone == null) phone = TextToSpeech(ctx.applicationContext) { phoneReady = it == TextToSpeech.SUCCESS }
    }

    fun stop() {
        generation++
        phone?.stop()
        try {
            player?.stop()
        } catch (_: Exception) {
        }
        player?.release()
        player = null
        try {
            track?.stop()
        } catch (_: Exception) {
        }
        track?.release()
        track = null
    }

    fun shutdown() {
        stop()
        phone?.shutdown()
        worker.shutdownNow()
    }

    /** Speaks [text] in [lang]. A new call interrupts the previous one. */
    fun speak(text: String, lang: String, speed: Float, providerId: String = prefs.ttsProvider) {
        if (text.isBlank()) return
        stop()
        val gen = generation
        val p = Providers.tts(providerId)
        if (p.kind == "phone") {
            ensurePhone()
            val tts = phone ?: return
            val go = {
                tts.language = Locale.forLanguageTag(lang)
                tts.setSpeechRate(speed.coerceIn(0.25f, 4f))
                tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "subtwin")
            }
            if (phoneReady) go() else worker.execute {
                // First use: give the engine a moment to start.
                repeat(20) { if (!phoneReady) Thread.sleep(100) }
                if (gen == generation && phoneReady) go()
            }
            return
        }
        worker.execute {
            try {
                val key = "${p.id}|$lang|$text"
                val bytes = synchronized(audioCache) { audioCache[key] } ?: synth(p, text, lang).also {
                    synchronized(audioCache) { audioCache[key] = it }
                }
                if (gen != generation) return@execute
                if (p.kind == "gemini-tts") playPcm(bytes, speed) else playMp3(bytes, speed)
            } catch (e: Exception) {
                onError?.invoke("${p.name}: ${e.message}")
            }
        }
    }

    private fun synth(p: Providers.Tts, text: String, lang: String): ByteArray {
        val key = prefs.key(p.id)
        if (p.needsKey && key.isBlank()) throw IllegalStateException("add your key in Settings")
        val model = prefs.model(p.id).ifBlank { p.defaultModel }
        val voice = prefs.voice(p.id).ifBlank { p.defaultVoice }
        val base = prefs.baseUrl(p.id).ifBlank { p.baseUrl }
        return when (p.kind) {
            "openai-speech" -> {
                require(base.isNotBlank()) { "set the server address in Settings" }
                val h = mutableMapOf<String, String>()
                if (key.isNotBlank()) h["Authorization"] = "Bearer $key"
                h["Content-Type"] = "application/json"
                val body = JSONObject().put("model", model).put("voice", voice).put("input", text)
                    .put("response_format", "mp3")
                Net.request("$base/audio/speech", "POST", h, body.toString().toByteArray())
            }
            "elevenlabs" -> {
                val v = voice.ifBlank { elevenVoices(key).firstOrNull()?.first ?: throw IllegalStateException("no voices on this account") }
                val body = JSONObject().put("text", text).put("model_id", model)
                Net.request(
                    "$base/v1/text-to-speech/$v?output_format=mp3_44100_128", "POST",
                    mapOf("xi-api-key" to key, "Content-Type" to "application/json"), body.toString().toByteArray()
                )
            }
            "gemini-tts" -> {
                val body = JSONObject()
                    .put("contents", JSONArray().put(JSONObject().put("parts", JSONArray().put(JSONObject().put("text", text)))))
                    .put(
                        "generationConfig", JSONObject()
                            .put("responseModalities", JSONArray().put("AUDIO"))
                            .put(
                                "speechConfig", JSONObject().put(
                                    "voiceConfig", JSONObject().put("prebuiltVoiceConfig", JSONObject().put("voiceName", voice))
                                )
                            )
                    )
                val res = Net.json("$base/models/$model:generateContent", body, mapOf("x-goog-api-key" to key))
                val data = res.getJSONArray("candidates").getJSONObject(0).getJSONObject("content")
                    .getJSONArray("parts").getJSONObject(0).getJSONObject("inlineData").getString("data")
                Base64.decode(data, Base64.DEFAULT)
            }
            else -> throw IllegalStateException("unsupported voice provider")
        }
    }

    /** ElevenLabs voices on the user's account: (id, name). */
    fun elevenVoices(key: String): List<kotlin.Pair<String, String>> {
        val res = JSONObject(String(Net.request("https://api.elevenlabs.io/v1/voices", headers = mapOf("xi-api-key" to key)), Charsets.UTF_8))
        val a = res.getJSONArray("voices")
        return (0 until a.length()).map { a.getJSONObject(it).let { o -> o.getString("voice_id") to o.optString("name") } }
    }

    private fun playMp3(bytes: ByteArray, speed: Float) {
        val f = File(ctx.cacheDir, "say.mp3")
        f.writeBytes(bytes)
        val mp = MediaPlayer()
        mp.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY).build())
        mp.setDataSource(f.absolutePath)
        mp.prepare()
        mp.playbackParams = PlaybackParams().setSpeed(speed.coerceIn(0.25f, 4f))
        mp.setOnCompletionListener { it.release(); if (player == it) player = null }
        player = mp
        mp.start()
    }

    /** Gemini returns 16-bit mono PCM at 24 kHz. */
    private fun playPcm(pcm: ByteArray, speed: Float) {
        val t = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY).build())
            .setAudioFormat(
                AudioFormat.Builder().setSampleRate(24000).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
            )
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(pcm.size)
            .build()
        t.write(pcm, 0, pcm.size)
        t.playbackParams = PlaybackParams().setSpeed(speed.coerceIn(0.25f, 4f))
        track = t
        t.play()
    }
}
