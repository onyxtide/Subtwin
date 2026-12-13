package app.subtwin

import com.google.android.gms.tasks.Tasks
import com.google.mlkit.common.model.DownloadConditions
import com.google.mlkit.common.model.RemoteModelManager
import com.google.mlkit.nl.translate.TranslateRemoteModel
import com.google.mlkit.nl.translate.TranslateLanguage
import com.google.mlkit.nl.translate.Translation
import com.google.mlkit.nl.translate.TranslatorOptions
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

/** Small blocking HTTP helper. Call it from a background thread only. */
object Net {
    class HttpError(val code: Int, val body: String) : Exception(describe(code, body))

    /** A short, readable message: never a web page dumped into the subtitle panel. */
    fun describe(code: Int, body: String): String {
        val why = when (code) {
            400 -> "bad request"
            401, 403 -> "key refused"
            404 -> "wrong address or model"
            429 -> "too many requests"
            in 500..599 -> "server error"
            else -> ""
        }
        val detail = try {
            val o = JSONObject(body)
            (o.optJSONObject("error")?.optString("message") ?: o.optString("message")).orEmpty()
        } catch (_: Exception) {
            ""
        }
        return buildString {
            append("HTTP ").append(code)
            if (why.isNotEmpty()) append(" (").append(why).append(")")
            if (detail.isNotBlank()) append(": ").append(detail.take(140))
        }
    }

    fun request(
        url: String,
        method: String = "GET",
        headers: Map<String, String> = emptyMap(),
        body: ByteArray? = null,
        timeoutMs: Int = 15000,
    ): ByteArray {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.requestMethod = method
            c.connectTimeout = timeoutMs
            c.readTimeout = timeoutMs
            for ((k, v) in headers) c.setRequestProperty(k, v)
            if (body != null) {
                c.doOutput = true
                c.outputStream.use { it.write(body) }
            }
            val code = c.responseCode
            val stream = if (code in 200..299) c.inputStream else c.errorStream
            val out = ByteArrayOutputStream()
            stream?.use { it.copyTo(out) }
            if (code !in 200..299) throw HttpError(code, out.toString("UTF-8"))
            return out.toByteArray()
        } finally {
            c.disconnect()
        }
    }

    fun json(url: String, payload: JSONObject, headers: Map<String, String>): JSONObject {
        val h = headers + ("Content-Type" to "application/json")
        return JSONObject(String(request(url, "POST", h, payload.toString().toByteArray()), Charsets.UTF_8))
    }

    fun enc(s: String): String = URLEncoder.encode(s, "UTF-8")

    /** A pasted full endpoint (".../v1/chat/completions") becomes the base the app adds paths to. */
    fun cleanBase(url: String): String {
        var u = url.trim().trimEnd('/')
        for (suffix in listOf("/chat/completions", "/completions", "/audio/speech", "/models")) {
            if (u.endsWith(suffix)) u = u.removeSuffix(suffix)
        }
        return u.trimEnd('/')
    }
}

/** Removes em dashes (and spaced en dashes) from model output, as the extension does. */
private val EM_DASH = 0x2014.toChar()
private val EN_DASH = 0x2013.toChar()
fun noDash(s: String): String =
    s.replace(Regex("\\s*$EM_DASH+\\s*"), ", ").replace(Regex("\\s+$EN_DASH+\\s+"), ", ")
        .replace(", ,", ",").trim().trimStart(',', ' ')

/** Reasoning models (DeepSeek R1, Qwen3, local ones) may put their thinking in the answer. */
fun stripThinking(s: String): String =
    s.replace(Regex("(?s)<think>.*?</think>"), "").replace(Regex("(?s)^.*</think>"), "").trim()

/** Google's free endpoint said "too many requests" and nothing could stand in. */
class RateLimited(msg: String) : Exception(msg)

/**
 * The phone's own translator (ML Kit): free, offline once a language's model is
 * downloaded (about 30 MB each, once), and never rate limited.
 */
object OnDevice {
    private val clients = HashMap<String, com.google.mlkit.nl.translate.Translator>()

    fun code(lang: String?): String? {
        if (lang.isNullOrBlank()) return null
        val base = when (val b = lang.substringBefore('-').lowercase()) {
            "iw" -> "he"
            "fil" -> "tl"
            "nb", "nn" -> "no"
            else -> b
        }
        return TranslateLanguage.fromLanguageTag(base)
    }

    fun supports(from: String?, to: String?) = code(from) != null && code(to) != null

    private fun client(s: String, t: String) = synchronized(clients) {
        clients.getOrPut("$s>$t") {
            Translation.getClient(TranslatorOptions.Builder().setSourceLanguage(s).setTargetLanguage(t).build())
        }
    }

    /** Both languages already on the phone (no download needed). */
    fun ready(from: String?, to: String?): Boolean {
        val s = code(from) ?: return false
        val t = code(to) ?: return false
        val mm = RemoteModelManager.getInstance()
        return try {
            listOf(s, t).filter { it != TranslateLanguage.ENGLISH }.all {
                Tasks.await(mm.isModelDownloaded(TranslateRemoteModel.Builder(it).build()), 5, TimeUnit.SECONDS)
            }
        } catch (_: Exception) {
            false
        }
    }

    /** Starts the one-time download on Wi-Fi only, without waiting for it. */
    fun prefetchOnWifi(from: String?, to: String?) {
        val s = code(from) ?: return
        val t = code(to) ?: return
        if (s == t) return
        client(s, t).downloadModelIfNeeded(DownloadConditions.Builder().requireWifi().build())
    }

    fun translate(text: String, from: String, to: String): String {
        val s = code(from) ?: throw IllegalArgumentException("The phone translator has no ${Langs.en(from)}")
        val t = code(to) ?: throw IllegalArgumentException("The phone translator has no ${Langs.en(to)}")
        if (s == t) return text
        val c = client(s, t)
        Tasks.await(c.downloadModelIfNeeded(), 180, TimeUnit.SECONDS)
        return Tasks.await(c.translate(text), 20, TimeUnit.SECONDS)
    }

    fun close() = synchronized(clients) {
        clients.values.forEach { it.close() }
        clients.clear()
    }
}

/**
 * Line and word translation through the provider picked in Settings. The free
 * Google endpoint is the default; when it is rate limited, the phone's own
 * translator stands in.
 */
class Translator(private val prefs: Prefs) {

    private val cache = object : LinkedHashMap<String, String>(256, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, String>?) = size > 600
    }
    @Synchronized private fun cached(k: String) = cache[k]
    @Synchronized private fun put(k: String, v: String) { cache[k] = v }

    companion object {
        // Shared by every Translator: Google limits the phone, not the object.
        @Volatile private var restUntil = 0L
        @Volatile private var restMs = 30_000L
        /** Set when the last line was translated by the phone because Google was busy. */
        @Volatile var lastFallback = false
    }

    private fun googleResting() = System.currentTimeMillis() < restUntil

    private fun rest() {
        restUntil = System.currentTimeMillis() + restMs
        restMs = (restMs * 2).coerceAtMost(5 * 60_000L)
    }

    /** Translates [text] (in [from] when known) into [to]. Throws on network or key errors. */
    fun translate(text: String, to: String, from: String? = null, providerId: String = prefs.trProvider): String {
        val p = Providers.tr(providerId)
        val k = "${p.id}|${prefs.model(p.id)}|${prefs.baseUrl(p.id)}|$to|$text"
        cached(k)?.let { return it }
        val out = when (p.kind) {
            "llm" -> llmTranslate(p, text, to)
            "deepl" -> deepl(p, text, to)
            "device" -> OnDevice.translate(text, from ?: throw IllegalStateException("language not recognised"), to)
            else -> googleOrPhone(text, to, from)
        }
        put(k, out)
        return out
    }

    private fun googleOrPhone(text: String, to: String, from: String?): String {
        lastFallback = false
        if (!googleResting()) {
            try {
                val r = google(text, to, from ?: "auto").first
                restMs = 30_000L
                return r
            } catch (e: Net.HttpError) {
                if (e.code != 429 && e.code != 403 && e.code != 503) throw e
                rest()
            }
        }
        if (OnDevice.supports(from, to)) {
            if (OnDevice.ready(from, to)) {
                lastFallback = true
                return OnDevice.translate(text, from!!, to)
            }
            // Its languages are not on the phone yet: fetch them on Wi-Fi, never on mobile data unasked.
            OnDevice.prefetchOnWifi(from, to)
            throw RateLimited(
                "Google's free translation is busy (too many requests) and tries again by itself in a minute. " +
                    "The phone translator downloads its languages on Wi-Fi and stands in after that."
            )
        }
        throw RateLimited("Google's free translation is busy (too many requests). It tries again by itself in a minute.")
    }

    /** Free Google endpoint: (translation, romanization of the source or ""). */
    fun google(text: String, to: String, from: String = "auto"): Pair<String, String> {
        val url = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=${Net.enc(from)}&tl=${Net.enc(to)}" +
            "&dt=t&dt=rm&q=${Net.enc(text)}"
        val arr = JSONArray(String(Net.request(url), Charsets.UTF_8))
        val segs = arr.optJSONArray(0) ?: return "" to ""
        val sb = StringBuilder()
        val roman = StringBuilder()
        for (i in 0 until segs.length()) {
            val s = segs.optJSONArray(i) ?: continue
            if (!s.isNull(0)) sb.append(s.optString(0))
            else if (s.length() > 3 && !s.isNull(3)) roman.append(s.optString(3))
        }
        return sb.toString().trim() to roman.toString().trim()
    }

    /** Romanization of a line (Arabic, Russian, Japanese, Korean, Hindi, Greek ...). "" when unavailable. */
    fun romanize(text: String, lang: String): String {
        val k = "rm|$lang|$text"
        cached(k)?.let { return it }
        if (googleResting()) return ""
        val r = try {
            google(text, if (Langs.same(lang, "en")) "es" else "en", lang.substringBefore('-')).second
        } catch (e: Net.HttpError) {
            if (e.code == 429) rest()
            return ""
        } catch (_: Exception) {
            return ""
        }
        put(k, r)
        return r
    }

    private fun base(p: Providers.Tr) = Net.cleanBase(prefs.baseUrl(p.id)).ifBlank { p.baseUrl }

    private fun headers(p: Providers.Tr): Map<String, String> {
        val key = prefs.key(p.id)
        require(key.isNotBlank() || !p.needsKey) { "Add your ${p.name} key in Settings" }
        return if (key.isNotBlank()) mapOf("Authorization" to "Bearer $key") else emptyMap()
    }

    /** Model ids the provider offers (GET /models), for the Settings picker. */
    fun listModels(p: Providers.Tr): List<String> {
        val b = base(p)
        require(b.isNotBlank()) { "Set the server address for ${p.name} first" }
        val res = JSONObject(String(Net.request("$b/models", headers = headers(p)), Charsets.UTF_8))
        val a = res.optJSONArray("data") ?: res.optJSONArray("models") ?: JSONArray()
        return (0 until a.length()).mapNotNull { i ->
            a.optJSONObject(i)?.let { o -> o.optString("id").ifBlank { o.optString("name").removePrefix("models/") } }
                ?: a.optString(i)
        }.filter { it.isNotBlank() }.distinct().sorted()
    }

    private fun llmCall(p: Providers.Tr, system: String, user: String, maxTokens: Int = 400): String {
        val b = base(p)
        require(b.isNotBlank()) { "Set the server address for ${p.name} in Settings" }
        val model = prefs.model(p.id).ifBlank { p.defaultModel }
        require(model.isNotBlank()) { "Pick a model for ${p.name} in Settings (Load models)" }
        val body = JSONObject().put("model", model)
        // OpenAI's reasoning models (any route: OpenAI, OpenRouter, custom) take only
        // the default temperature and the newer token field.
        if (Regex("^(gpt-5|gpt-6|o[1-9])").containsMatchIn(model.substringAfterLast('/'))) {
            body.put("max_completion_tokens", maxTokens)
        } else {
            body.put("temperature", 0.2).put("max_tokens", maxTokens)
        }
        body.put(
            "messages", JSONArray()
                .put(JSONObject().put("role", "system").put("content", system))
                .put(JSONObject().put("role", "user").put("content", user))
        )
        // DashScope "flash" models think by default, which triples latency.
        if (p.id == "qwen") body.put("enable_thinking", false)
        val res = Net.json("$b/chat/completions", body, headers(p))
        val content = res.getJSONArray("choices").getJSONObject(0).getJSONObject("message").optString("content")
        return noDash(stripThinking(content).trim().trim('"'))
    }

    private fun llmTranslate(p: Providers.Tr, text: String, to: String): String = llmCall(
        p,
        "You translate subtitles for a language learner. Translate the user's line into ${Langs.en(to)}. " +
            "Keep it natural and short, keep names as they are. Output only the translation, no quotes, " +
            "no notes. Never use em dashes.",
        text,
    )

    private fun deepl(p: Providers.Tr, text: String, to: String): String {
        val key = prefs.key(p.id)
        require(key.isNotBlank()) { "Add your DeepL key in Settings" }
        val target = Langs.get(to)?.deepl ?: throw IllegalArgumentException("DeepL cannot translate into ${Langs.en(to)}")
        val host = if (key.endsWith(":fx")) "https://api-free.deepl.com" else "https://api.deepl.com"
        val form = "text=${Net.enc(text)}&target_lang=${Net.enc(target)}"
        val res = Net.request(
            "$host/v2/translate", "POST",
            mapOf("Authorization" to "DeepL-Auth-Key $key", "Content-Type" to "application/x-www-form-urlencoded"),
            form.toByteArray(),
        )
        return JSONObject(String(res, Charsets.UTF_8)).getJSONArray("translations").getJSONObject(0).optString("text")
    }

    /** Short explanation of a word in context, in the user's language, from the chosen AI model. */
    fun explain(word: String, line: String, learn: String, mine: String): String {
        val id = prefs.aiProvider.ifBlank { prefs.trProvider }
        val p = Providers.tr(id)
        require(p.kind == "llm") { "Pick an AI model for word cards in Settings > Translation" }
        val reading = if (Langs.isZh(learn)) "pinyin with tone marks" else "pronunciation in Latin letters"
        return llmCall(
            p,
            "You are a friendly ${Langs.en(learn)} tutor. Answer in ${Langs.en(mine)}. Be brief: at most 70 words. " +
                "Never use em dashes.",
            "Word: \"$word\"\nSubtitle line: \"$line\"\n" +
                "Give: 1) $reading, 2) meaning in this line, 3) one short everyday example with its translation.",
            300,
        )
    }
}
