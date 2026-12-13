package app.subtwin

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/** Small blocking HTTP helper. Call it from a background thread only. */
object Net {
    class HttpError(val code: Int, val body: String) : Exception("HTTP $code: ${body.take(200)}")

    fun request(
        url: String,
        method: String = "GET",
        headers: Map<String, String> = emptyMap(),
        body: ByteArray? = null,
        timeoutMs: Int = 20000,
    ): ByteArray {
        val c = URL(url).openConnection() as HttpURLConnection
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
        c.disconnect()
        if (code !in 200..299) throw HttpError(code, out.toString("UTF-8"))
        return out.toByteArray()
    }

    fun json(url: String, payload: JSONObject, headers: Map<String, String>): JSONObject {
        val h = headers + ("Content-Type" to "application/json")
        return JSONObject(String(request(url, "POST", h, payload.toString().toByteArray()), Charsets.UTF_8))
    }

    fun enc(s: String): String = URLEncoder.encode(s, "UTF-8")
}

/** Removes em dashes (and spaced en dashes) from model output, as the extension does. */
private val EM_DASH = 0x2014.toChar()
private val EN_DASH = 0x2013.toChar()
fun noDash(s: String): String =
    s.replace(Regex("\\s*$EM_DASH+\\s*"), ", ").replace(Regex("\\s+$EN_DASH+\\s+"), ", ")
        .replace(", ,", ",").trim().trimStart(',', ' ')

/**
 * Line and word translation through the provider picked in Settings. The free
 * Google endpoint is the default and the fallback for romanization.
 */
class Translator(private val prefs: Prefs) {
    private val cache = object : LinkedHashMap<String, String>(256, 0.75f, true) {
        override fun removeEldestEntry(e: MutableMap.MutableEntry<String, String>?) = size > 600
    }

    @Synchronized private fun cached(k: String) = cache[k]
    @Synchronized private fun put(k: String, v: String) { cache[k] = v }

    /** Translates [text] into [to]. Throws on network or key errors. */
    fun translate(text: String, to: String, providerId: String = prefs.trProvider): String {
        val k = "$providerId|$to|$text"
        cached(k)?.let { return it }
        val p = Providers.tr(providerId)
        val out = when (p.kind) {
            "llm" -> llmTranslate(p, text, to)
            "deepl" -> deepl(p, text, to)
            else -> google(text, to).first
        }
        put(k, out)
        return out
    }

    /** Free Google endpoint: (translation, romanization of the source or ""). */
    fun google(text: String, to: String): Pair<String, String> {
        val url = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${Net.enc(to)}" +
            "&dt=t&dt=rm&q=${Net.enc(text)}"
        val arr = JSONArray(String(Net.request(url), Charsets.UTF_8))
        val segs = arr.optJSONArray(0) ?: return "" to ""
        val sb = StringBuilder()
        var roman = ""
        for (i in 0 until segs.length()) {
            val s = segs.optJSONArray(i) ?: continue
            if (!s.isNull(0)) sb.append(s.optString(0))
            else if (s.length() > 3 && !s.isNull(3)) roman = s.optString(3)
        }
        return sb.toString().trim() to roman.trim()
    }

    /** Romanization of a line (Arabic, Russian, Japanese, Korean, Hindi, Greek ...). */
    fun romanize(text: String, lang: String): String {
        val k = "rm|$lang|$text"
        cached(k)?.let { return it }
        val r = try {
            google(text, if (Langs.same(lang, "en")) "es" else "en").second
        } catch (_: Exception) {
            ""
        }
        put(k, r)
        return r
    }

    private fun llmCall(p: Providers.Tr, system: String, user: String, maxTokens: Int = 400): String {
        val base = (if (p.editableBase || prefs.baseUrl(p.id).isNotBlank()) prefs.baseUrl(p.id) else "").ifBlank { p.baseUrl }
        require(base.isNotBlank()) { "Set the server address for ${p.name} in Settings" }
        val model = prefs.model(p.id).ifBlank { p.defaultModel }
        require(model.isNotBlank()) { "Pick a model for ${p.name} in Settings" }
        val key = prefs.key(p.id)
        require(key.isNotBlank() || !p.needsKey) { "Add your ${p.name} key in Settings" }
        val body = JSONObject().put("model", model)
        // OpenAI's current models take only the default temperature and the newer token field.
        if (p.id == "openai") body.put("max_completion_tokens", maxTokens)
        else body.put("temperature", 0.2).put("max_tokens", maxTokens)
        body.put(
                "messages", JSONArray()
                    .put(JSONObject().put("role", "system").put("content", system))
                    .put(JSONObject().put("role", "user").put("content", user))
            )
        // DashScope "flash" models think by default, which triples latency.
        if (p.id == "qwen") body.put("enable_thinking", false)
        val headers = mutableMapOf<String, String>()
        if (key.isNotBlank()) headers["Authorization"] = "Bearer $key"
        val res = Net.json("$base/chat/completions", body, headers)
        val content = res.getJSONArray("choices").getJSONObject(0).getJSONObject("message").optString("content")
        return noDash(content.trim().trim('"'))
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
        require(p.kind == "llm") { "Pick an AI model for word cards in Settings" }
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
