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

    /**
     * A request that can be called off from another thread. A subtitle that has
     * already gone by must not hold a connection open for its full timeout: the
     * phone test showed new lines stuck on "…" behind answers nobody would see.
     */
    class Call {
        @Volatile var cancelled = false
            private set
        @Volatile internal var conn: HttpURLConnection? = null
        /** The longest one request of this call may wait, 0 = the request's own limit. */
        @Volatile var timeoutMs = 0
        fun cancel() {
            cancelled = true
            runCatching { conn?.disconnect() }
        }
    }
    /** The call the current thread's requests belong to, if any. */
    val current = ThreadLocal<Call?>()

    /** A short, readable message: never a web page dumped into the subtitle panel. */
    private val NOT_CHAT = Regex("not a chat model|not supported in the v1/chat/completions|chat/completions.*not supported|only supported in v1/responses|does not support chat", RegexOption.IGNORE_CASE)

    fun describe(code: Int, body: String): String {
        // A speech, transcription or completions-only model picked from the list answers
        // with a sentence about endpoints: it is the model that does not fit, not the key.
        if ((code == 400 || code == 404) && NOT_CHAT.containsMatchIn(body)) {
            return "HTTP $code: this model is not a chat model. Pick a chat (text) model in Settings."
        }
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
            (o.optJSONObject("error")?.str("message") ?: o.str("message")).orEmpty()
        } catch (_: Exception) {
            ""
        }
        return buildString {
            append("HTTP ").append(code)
            if (why.isNotEmpty()) append(" (").append(why).append(")")
            if (detail.isNotBlank()) append(": ").append(detail.take(140))
        }
    }

    /**
     * Plain http only to this phone or the home network (Ollama, LM Studio on the Wi-Fi):
     * a mistyped http://api.openai.com must never send a key over the internet unencrypted.
     * The manifest still allows cleartext, since Android's network rules cannot list
     * private address ranges.
     */
    private fun requireSafeScheme(u: URL) {
        val proto = u.protocol.lowercase()
        if (proto == "https") return
        if (proto != "http") throw IllegalArgumentException("Only https:// (or local http://) addresses are allowed")
        val host = u.host.lowercase().trim('[', ']')
        if (host == "localhost" || host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".home.arpa")) return
        val addrs = try {
            java.net.InetAddress.getAllByName(host).toList()
        } catch (_: Exception) {
            emptyList()
        }
        fun local(a: java.net.InetAddress): Boolean {
            if (a.isLoopbackAddress || a.isSiteLocalAddress || a.isLinkLocalAddress) return true
            val b = a.address
            // IPv6 unique local (fc00::/7) and the 100.64/10 range VPNs such as Tailscale use.
            if (b.size == 16 && (b[0].toInt() and 0xfe) == 0xfc) return true
            return b.size == 4 && (b[0].toInt() and 0xff) == 100 && (b[1].toInt() and 0xc0) == 64
        }
        if (addrs.isEmpty() || !addrs.all { local(it) }) {
            throw IllegalArgumentException("http:// is only for a server on this phone or your home network. Use https:// for $host")
        }
    }

    fun request(
        url: String,
        method: String = "GET",
        headers: Map<String, String> = emptyMap(),
        body: ByteArray? = null,
        timeoutMs: Int = 15000,
    ): ByteArray {
        val call = current.get()
        if (call?.cancelled == true) throw java.io.InterruptedIOException("superseded")
        val u = URL(url)
        requireSafeScheme(u)
        val c = u.openConnection() as HttpURLConnection
        call?.conn = c
        try {
            c.requestMethod = method
            val limit = call?.timeoutMs?.takeIf { it in 1 until timeoutMs } ?: timeoutMs
            c.connectTimeout = limit
            c.readTimeout = limit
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
            if (call?.conn === c) call.conn = null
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
        for (suffix in listOf("/chat/completions", "/completions", "/messages", "/audio/speech", "/models")) {
            if (u.endsWith(suffix)) u = u.removeSuffix(suffix)
        }
        return u.trimEnd('/')
    }
}

/** An earlier line ([s]) and its translation ([t]) into the language now asked for. */
data class Ctx(val s: String, val t: String = "")

/**
 * A string field, "" when missing or JSON null. org.json's optString gives the four
 * letters "null" for a null value: a model answering "content": null showed "null"
 * as a subtitle, and a backup with "py": null saved "null" as a reading.
 */
fun JSONObject.str(k: String): String = if (isNull(k)) "" else optString(k, "")
fun JSONArray.str(i: Int): String = if (isNull(i)) "" else optString(i, "")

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
            "in" -> "id"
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
        /**
         * Lines from automatic captions carry hearing slips and thinking sounds; and any
         * subtitle's punctuation says who speaks: keep it. (The extension's SOURCE_RULES.)
         */
        const val SOURCE_RULES =
            "- The line may come from automatic speech recognition: little punctuation, " +
                "the odd misheard word, and thinking sounds such as mm, hmm, uh, um. Translate a " +
                "thinking sound as a natural hesitation in the target language (never as a unit: " +
                "mm is not millimetres) and read an obvious mishearing as what was meant, " +
                "without adding anything that was not said.\n" +
                "- Keep the punctuation that carries meaning: quotation marks around speech, " +
                "a colon that introduces it, question and exclamation marks, so quoted speech " +
                "never blurs with the sentence that reports it.\n"

        /** "mm" alone or as a word becomes "hmm"; "5 mm" (a number before it) stays a unit. */
        fun cleanAsr(t: String): String {
            if (Regex("^\\s*[mM]{2,}[.!?…]*\\s*$").matches(t)) return t.replaceFirst(Regex("[mM]{2,}"), "hmm")
            return Regex("(^|[^\\d\\s]\\s+)([mM]{2,})(?=$|[\\s,.;:!?…])").replace(t) { it.groupValues[1] + "hmm" }
        }

        /** A line that is only a hesitation (mm, hmm, uh, um, erm). */
        private val FILLER = Regex("^(?:h?m{2,}|hm+|uh+|um+|erm)[.,!?…]*$", RegexOption.IGNORE_CASE)
        fun isFiller(t: String) = FILLER.matches(t.trim())

        /** After a failure, how long a stand-in translates before your own engine is asked again. */
        private const val ENGINE_REST = 20_000L
        /** Servers that may sit in your own home: their lines never go to Google. */
        val LOCAL_AI = setOf("custom", "ollama", "lmstudio")

        private const val CTX_MAX_LINES = 3
        private const val CTX_MAX_CHARS = 240

        /** At most the last three lines, each cut to 240 characters, never the line itself. */
        fun cleanContext(ctx: List<Ctx>, text: String): List<Ctx> {
            fun one(v: String) = v.replace(Regex("\\s+"), " ").trim().take(CTX_MAX_CHARS)
            return ctx.filter { one(it.s).isNotEmpty() && one(it.s) != one(text) }
                .takeLast(CTX_MAX_LINES).map { Ctx(one(it.s), one(it.t)) }
        }

        fun contextBlock(ctx: List<Ctx>, lang: String): String {
            if (ctx.isEmpty()) return ""
            return "The lines just before this one in the same video, for context only. Never " +
                "translate or repeat them. Use them to tell who speaks to whom, to settle pronouns, " +
                "gender and formality, and to keep names and terms as they were translated before:\n" +
                ctx.joinToString("\n") { "Earlier: " + it.s + if (it.t.isNotEmpty()) "\nIn $lang: " + it.t else "" }
        }

        // Shared by every Translator: Google limits the phone, not the object.
        @Volatile private var restUntil = 0L
        @Volatile private var restMs = 30_000L
        /**
         * Lines ("to|text") the phone translated because Google was busy. Per line, not
         * one flag: the two translations of a line run at the same time.
         */
        private val fellBackSet = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
        fun fellBack(text: String, to: String) = fellBackSet.contains("$to|$text")
    }

    /**
     * Your own translator failed: (its name, why). Set by the panel, which says so once.
     * With it set, another translator may stand in for the line, see [standIn]. The Test
     * button leaves it unset and shows the provider's own error.
     */
    var onStandIn: ((String, String) -> Unit)? = null
    private var engineKey = ""
    @Volatile private var engineRestUntil = 0L
    @Volatile private var engineRestMs = ENGINE_REST

    private fun googleResting() = System.currentTimeMillis() < restUntil

    private fun rest() {
        restUntil = System.currentTimeMillis() + restMs
        restMs = (restMs * 2).coerceAtMost(5 * 60_000L)
    }

    /**
     * Translates [text] (in [from] when known) into [to]. Throws on network or key errors.
     * [ctx] holds the lines just before it with their translations into [to]: the own-key
     * engines (AI models, DeepL) read it to keep pronouns, formality and names consistent.
     */
    fun translate(
        text: String, to: String, from: String? = null, providerId: String = prefs.trProvider,
        ctx: List<Ctx> = emptyList(),
    ): String {
        val p = Providers.tr(providerId)
        // The source language is part of the key: 手紙 is a letter in Japanese, toilet paper in Chinese.
        val k = "${p.id}|${prefs.model(p.id)}|${prefs.baseUrl(p.id)}|${from.orEmpty()}|$to|$text"
        cached(k)?.let { return it }
        if (onStandIn != null && (p.kind == "llm" || p.kind == "deepl")) {
            // Another engine, model or key: it has not failed yet.
            val ek = "${p.id}|${prefs.model(p.id)}|${prefs.baseUrl(p.id)}|${prefs.keyFor(p.id).hashCode()}"
            synchronized(this) {
                if (ek != engineKey) {
                    engineKey = ek
                    engineRestUntil = 0L
                    engineRestMs = ENGINE_REST
                }
            }
            if (System.currentTimeMillis() < engineRestUntil) standIn(p, text, to, from)?.let { return it }
            try {
                return Logic.oneLine(engine(p, text, to, from, ctx)).also {
                    engineRestMs = ENGINE_REST
                    put(k, it)
                }
            } catch (e: Exception) {
                if (Net.current.get()?.cancelled == true || e is InterruptedException) throw e
                // Not kept in the cache: the next time the line comes, your own engine is asked.
                val r = standIn(p, text, to, from) ?: throw e
                engineRestUntil = System.currentTimeMillis() + engineRestMs
                engineRestMs = (engineRestMs * 2).coerceAtMost(5 * 60_000L)
                onStandIn?.invoke(p.name, (e.message ?: "error").take(100))
                return r
            }
        }
        val out = Logic.oneLine(engine(p, text, to, from, ctx))
        put(k, out)
        return out
    }

    private fun engine(p: Providers.Tr, text: String, to: String, from: String?, ctx: List<Ctx>): String = when (p.kind) {
        "llm" -> llmLine(p, text, to, from, cleanContext(ctx, text)).ifBlank { throw IllegalStateException("${p.name}: empty answer") }
        "deepl" -> deepl(p, text, to, cleanContext(ctx, text))
        "device" -> OnDevice.translate(text, from ?: throw IllegalStateException("language not recognised"), to)
        else -> googleOrPhone(text, to, from)
    }

    /**
     * The line from another translator when your own does not answer, or null: the phone's
     * own when it has both languages (nothing leaves the phone), else Google when you
     * allowed it in Settings, and never for an AI on your own network.
     */
    private fun standIn(p: Providers.Tr, text: String, to: String, from: String?): String? {
        try {
            if (OnDevice.supports(from, to) && OnDevice.ready(from, to)) {
                val local = OnDevice.translate(text, from!!, to)
                if (local.isNotBlank()) return local
            }
        } catch (_: Exception) {
        }
        val google = prefs.standIn && p.id !in LOCAL_AI
        if (google && !googleResting()) {
            try {
                return Logic.oneLine(google(text, to, from ?: "auto").first).ifBlank { null }
            } catch (e: Exception) {
                if (e is Net.HttpError && e.code == 429) rest()
                if (Net.current.get()?.cancelled == true) throw e
            }
        }
        return null
    }

    private fun googleOrPhone(text: String, to: String, from: String?): String {
        fellBackSet.remove("$to|$text")
        if (fellBackSet.size > 200) fellBackSet.clear()
        if (!googleResting()) {
            try {
                val r = google(text, to, from ?: "auto").first
                restMs = 30_000L
                return r
            } catch (e: Net.HttpError) {
                if (e.code != 429 && e.code != 403 && e.code != 503) throw e
                rest()
            } catch (e: java.io.IOException) {
                // No connection (a downloaded film on a plane): the phone's translator, when it has the languages.
                if (Net.current.get()?.cancelled == true || !OnDevice.supports(from, to) || !OnDevice.ready(from, to)) throw e
                return OnDevice.translate(text, from!!, to)
            }
        }
        if (OnDevice.supports(from, to)) {
            if (OnDevice.ready(from, to)) {
                fellBackSet.add("$to|$text")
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

    /**
     * An example sentence from Tatoeba (CC BY 2.0 FR, no key), as the extension's
     * word card: a short sentence that really contains the word, with its
     * translation in your language when Tatoeba has one, else in English.
     * "" when there is none.
     */
    fun example(word: String, lang: String, mine: String): String {
        val from = tatoeba(lang) ?: return ""
        val to = tatoeba(mine)
        val k = "tt|$lang|$mine|$word"
        cached(k)?.let { return it }
        var ex = ""
        try {
            val want = listOfNotNull(to, "eng").distinct().joinToString(",")
            val url = "https://api.tatoeba.org/unstable/sentences?lang=$from&q=" + Net.enc("\"$word\"") +
                "&sort=words&limit=30&showtrans:lang=$want"
            val j = JSONObject(String(Net.request(url), Charsets.UTF_8))
            val data = j.optJSONArray("data") ?: JSONArray()
            val low = word.lowercase()
            var best: kotlin.Pair<String, String>? = null
            var bestScore = Int.MAX_VALUE
            for (i in 0 until data.length()) {
                val o = data.optJSONObject(i) ?: continue
                val text = o.str("text")
                if (text.isEmpty() || text.length > 80 || !text.lowercase().contains(low)) continue
                val tr = o.optJSONArray("translations") ?: continue
                var mineTr: String? = null
                var engTr: String? = null
                fun scan(a: JSONArray) {
                    for (t in 0 until a.length()) {
                        val x = a.opt(t)
                        if (x is JSONArray) scan(x) else if (x is JSONObject) {
                            if (x.str("lang") == to && mineTr == null) mineTr = x.str("text")
                            if (x.str("lang") == "eng" && engTr == null) engTr = x.str("text")
                        }
                    }
                }
                scan(tr)
                val pick = mineTr ?: engTr ?: continue
                // Your language first, then the shortest sentence.
                val score = (if (mineTr != null) 0 else 1000) + text.length
                if (score < bestScore) {
                    bestScore = score
                    best = text to pick
                }
            }
            best?.let { ex = noDash("${it.first} (${it.second})") }
        } catch (_: Exception) {
        }
        put(k, ex)
        return ex
    }

    private fun tatoeba(l: String): String? {
        val m = mapOf(
            "zh" to "cmn", "yue" to "yue", "ja" to "jpn", "ko" to "kor", "es" to "spa", "fr" to "fra", "de" to "deu",
            "it" to "ita", "pt" to "por", "ru" to "rus", "uk" to "ukr", "el" to "ell", "en" to "eng", "ar" to "ara",
            "iw" to "heb", "he" to "heb", "hi" to "hin", "th" to "tha", "vi" to "vie", "tr" to "tur", "nl" to "nld",
            "pl" to "pol", "sv" to "swe", "da" to "dan", "no" to "nob", "nb" to "nob", "fi" to "fin", "cs" to "ces",
            "hu" to "hun", "ro" to "ron", "bg" to "bul", "hr" to "hrv", "sr" to "srp", "sk" to "slk", "sl" to "slv",
            "lt" to "lit", "lv" to "lvs", "et" to "est", "fa" to "pes", "id" to "ind", "ms" to "zsm", "bn" to "ben",
            "ta" to "tam", "te" to "tel", "mr" to "mar", "ur" to "urd", "fil" to "tgl", "tl" to "tgl", "sw" to "swh",
            "ca" to "cat", "eu" to "eus", "is" to "isl", "af" to "afr", "ka" to "kat", "hy" to "hye", "la" to "lat",
        )
        return m[l] ?: m[l.substringBefore('-').lowercase()]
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
            if (!s.isNull(0)) sb.append(s.str(0))
            else if (s.length() > 3 && !s.isNull(3)) roman.append(s.str(3))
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

    /**
     * Claude is spoken to in Anthropic's own Messages API (POST /messages, x-api-key,
     * anthropic-version). Its OpenAI-compatible layer passed our temperature through,
     * and Haiku 5.5 / Sonnet 5.5 answer any non-default sampling value with HTTP 400.
     * A custom endpoint on api.anthropic.com gets the same treatment.
     */
    private fun isAnthropic(p: Providers.Tr): Boolean =
        p.id == "claude" || Regex("(^|\\.)anthropic\\.com$", RegexOption.IGNORE_CASE)
            .containsMatchIn(runCatching { java.net.URI(base(p)).host.orEmpty() }.getOrDefault(""))

    private fun headers(p: Providers.Tr): Map<String, String> {
        val key = prefs.keyFor(p.id)
        require(key.isNotBlank() || !p.needsKey) { "Add your ${p.name} key in Settings" }
        if (isAnthropic(p)) {
            val h = mutableMapOf("anthropic-version" to "2023-06-01")
            if (key.isNotBlank()) h["x-api-key"] = key
            return h
        }
        return if (key.isNotBlank()) mapOf("Authorization" to "Bearer $key") else emptyMap()
    }

    /** Model ids the provider offers (GET /models), for the Settings picker. */
    fun listModels(p: Providers.Tr): List<String> {
        val b = base(p)
        require(b.isNotBlank()) { "Set the server address for ${p.name} first" }
        val path = if (isAnthropic(p)) "/models?limit=100" else "/models"
        val res = JSONObject(String(Net.request("$b$path", headers = headers(p)), Charsets.UTF_8))
        val a = res.optJSONArray("data") ?: res.optJSONArray("models") ?: JSONArray()
        return (0 until a.length()).mapNotNull { i ->
            a.optJSONObject(i)?.let { o -> o.str("id").ifBlank { o.str("name").removePrefix("models/") } }
                ?: a.str(i)
        }.filter { it.isNotBlank() && !NOT_CHAT_MODEL.containsMatchIn(it) }.distinct().sorted()
    }

    /** Models that cannot chat (speech, images, embeddings, moderation): left out of the picker. */
    private val NOT_CHAT_MODEL = Regex(
        "(whisper|tts|dall-e|embedding|embed-|moderation|transcribe|realtime|gpt-image|imagen|veo|-audio|rerank|text-search|davinci-00|babbage)",
        RegexOption.IGNORE_CASE,
    )

    /**
     * What a server refused for one model: no temperature, another effort ("" = none
     * sent), no switch for thinking.
     */
    private data class ParamFix(val noTemp: Boolean = false, val effort: String? = null, val noSwitch: Boolean = false)
    private val paramFix = java.util.concurrent.ConcurrentHashMap<String, ParamFix>()

    private fun chatBody(
        base: String, model: String, system: String, user: String, maxTokens: Int, fix: ParamFix, image: String? = null,
    ): JSONObject {
        val body = JSONObject().put("model", model)
        val quick = Thinking.quick(base, model)
        val effort = fix.effort ?: quick.effort
        if (effort.isNotEmpty()) {
            if (base.contains("openrouter.ai")) body.put("reasoning", JSONObject().put("effort", effort))
            else body.put("reasoning_effort", effort)
        }
        when (quick.switch.takeIf { !fix.noSwitch }) {
            "thinking" -> body.put("thinking", JSONObject().put("type", "disabled"))
            "enable_thinking" -> body.put("enable_thinking", false)
        }
        // OpenAI's reasoning models (any route: OpenAI, OpenRouter, custom) take only
        // the newer token field.
        val reasoning = Regex("^(gpt-5|gpt-6|o[1-9])").containsMatchIn(model.substringAfterLast('/'))
        // Thinking counts against this ceiling: 400 could be spent before the first word of the answer.
        val room = if (quick.thinks || (effort.isNotEmpty() && effort != "none")) maxOf(maxTokens, 2000) else maxTokens
        body.put(if (reasoning) "max_completion_tokens" else "max_tokens", room)
        if (!fix.noTemp && !(reasoning && effort != "none")) body.put("temperature", 0.2)
        body.put(
            "messages", JSONArray()
                .put(JSONObject().put("role", "system").put("content", system))
                .put(JSONObject().put("role", "user").put("content", if (image == null) user else JSONArray()
                    .put(JSONObject().put("type", "text").put("text", user))
                    .put(JSONObject().put("type", "image_url").put("image_url", JSONObject().put("url", "data:image/jpeg;base64,$image")))))
        )
        return body
    }

    /** After a 400 that names a field we sent: the request to try instead, or null. */
    private fun fixFor(detail: String, body: JSONObject, fix: ParamFix): ParamFix? {
        if (Regex("temperature", RegexOption.IGNORE_CASE).containsMatchIn(detail) && body.has("temperature")) {
            return fix.copy(noTemp = true)
        }
        if (Regex("reasoning|thinking|effort", RegexOption.IGNORE_CASE).containsMatchIn(detail)) {
            val sent = body.str("reasoning_effort").ifEmpty { body.optJSONObject("reasoning")?.str("effort").orEmpty() }
            if (sent.isNotEmpty()) return fix.copy(effort = Thinking.next(sent))
            if (body.has("thinking") || body.has("enable_thinking")) return fix.copy(noSwitch = true)
        }
        return null
    }

    private fun llmCall(p: Providers.Tr, system: String, user: String, maxTokens: Int = 400, keepQuotes: Boolean = false): String {
        val out = llmRaw(p, system, user, maxTokens)
        return if (keepQuotes) out else out.trim('"')
    }

    private fun llmRaw(p: Providers.Tr, system: String, user: String, maxTokens: Int, image: String? = null): String {
        val b = base(p)
        require(b.isNotBlank()) { "Set the server address for ${p.name} in Settings" }
        val model = prefs.model(p.id).ifBlank { p.defaultModel }
        require(model.isNotBlank()) { "Pick a model for ${p.name} in Settings (Load models)" }
        if (isAnthropic(p)) return noDash(stripThinking(anthropicCall(p, b, model, system, user, image)).trim())
        val fixKey = "$b|$model"
        // A server that refuses one field by name gets the same request again without
        // it, and the answer is kept for this model: one extra round trip once, not one
        // per line (as the extension's llmParamFix).
        var res: JSONObject? = null
        for (attempt in 0..4) {
            val fix = paramFix[fixKey] ?: ParamFix()
            val body = chatBody(b, model, system, user, maxTokens, fix, image)
            try {
                res = Net.json("$b/chat/completions", body, headers(p))
                break
            } catch (e: Net.HttpError) {
                val next = if ((e.code == 400 || e.code == 422) && attempt < 4) fixFor(e.body, body, fix) else null
                if (next == null) throw e
                paramFix[fixKey] = next
            }
        }
        res!!
        val content = res.getJSONArray("choices").getJSONObject(0).getJSONObject("message").str("content")
        return noDash(stripThinking(content).trim())
    }

    /**
     * One Messages API call. No temperature (Haiku 5.5 and Sonnet 5.5 refuse any
     * non-default value). Thinking is kept out of the way: Haiku 5.x can switch it
     * off; models from 4.6 on that think by default get effort "low"; older ones
     * (Haiku 4.5, Sonnet/Opus 4.5 and before) do not think unless asked. max_tokens
     * is required, and thinking counts against it, so it gets headroom.
     */
    private fun anthropicCall(p: Providers.Tr, b: String, model: String, system: String, user: String, image: String? = null): String {
        val content: Any = if (image == null) user else JSONArray()
            .put(JSONObject().put("type", "image").put("source", JSONObject().put("type", "base64").put("media_type", "image/jpeg").put("data", image)))
            .put(JSONObject().put("type", "text").put("text", user))
        val body = JSONObject()
            .put("model", model)
            .put("max_tokens", 4096)
            .put("system", system)
            .put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", content)))
        val old = Regex("^claude-(?:[23]|instant|(?:haiku|sonnet|opus)-4-5|opus-4-1|(?:sonnet|opus)-4-(?:0|20\\d{6}))")
        when {
            model.startsWith("claude-haiku-5") -> body.put("thinking", JSONObject().put("type", "disabled"))
            !old.containsMatchIn(model) -> body.put("output_config", JSONObject().put("effort", "low"))
        }
        val res = Net.json("$b/messages", body, headers(p))
        if (res.str("stop_reason") == "refusal") throw IllegalStateException("${p.name} declined this line")
        val blocks = res.optJSONArray("content") ?: JSONArray()
        return buildString {
            for (i in 0 until blocks.length()) {
                val o = blocks.optJSONObject(i) ?: continue
                if (o.str("type") == "text") append(o.str("text"))
            }
        }
    }

    /** What the phone's language reader is sure an answer is written in; set by the panel. */
    var readLang: ((String) -> String?)? = null
    /** Models ("id|model|to") that needed the stricter words once: they get them from the start. */
    private val strictFor = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    /**
     * A small model now and then answers in a language of its own choice: the line comes
     * back as it was, or in your language when the one you learn was asked for, and the
     * panel then showed one line, or a pair nobody chose. Such an answer is asked for once
     * more, in stronger words; after that it counts as failed (see [translate]).
     */
    private fun llmLine(p: Providers.Tr, text: String, to: String, from: String?, ctx: List<Ctx>): String {
        val key = "${p.id}|${prefs.model(p.id)}|$to"
        val first = llmTranslate(p, text, to, from, ctx, strict = key in strictFor)
        if (!Logic.wrongLanguage(first, text, from, to, readLang?.invoke(first))) return first
        SubtwinService.dlog("${p.name}: answer not in $to, asked again")
        val second = try {
            llmTranslate(p, text, to, from, emptyList(), strict = true)
        } catch (e: Exception) {
            if (Net.current.get()?.cancelled == true || e is InterruptedException) throw e
            ""
        }
        if (second.isNotBlank() && !Logic.wrongLanguage(second, text, from, to)) {
            strictFor.add(key)
            return second
        }
        // Only the language reader doubted it: better than no line.
        if (!Logic.wrongLanguage(first, text, from, to)) return first
        throw IllegalStateException("${p.name} (${prefs.model(p.id)}) did not answer in ${Langs.en(to)}")
    }

    private fun llmTranslate(p: Providers.Tr, text: String, to: String, from: String?, ctx: List<Ctx>, strict: Boolean): String {
        val lang = Langs.en(to)
        return llmCall(
            p,
            "You translate subtitles for a language learner. Translate the user's line into $lang. " +
                (if (from != null) "The line is most likely in ${Langs.en(from)}. " else "") +
                "Write $lang and no other language. " +
                "Keep it natural and short, keep names as they are. Output only the translation, no notes. " +
                "Never use em dashes.\n" + SOURCE_RULES + contextBlock(ctx, lang) +
                (if (strict) "\nIMPORTANT: earlier answers were not in $lang. Every word except names must be in $lang, whatever language the line is in." else ""),
            // Said again next to the line: small models hold on to what they read last.
            "Translate into $lang:\n$text",
            // Quotation marks that belong to the line stay (quoted speech); ones the model
            // put around its answer go.
            keepQuotes = text.trim().let { it.startsWith('"') && it.endsWith('"') },
        )
    }

    private fun deepl(p: Providers.Tr, text: String, to: String, ctx: List<Ctx> = emptyList()): String {
        val key = prefs.key(p.id)
        require(key.isNotBlank()) { "Add your DeepL key in Settings" }
        val target = Langs.get(to)?.deepl ?: throw IllegalArgumentException("DeepL cannot translate into ${Langs.en(to)}")
        val host = if (key.endsWith(":fx")) "https://api-free.deepl.com" else "https://api.deepl.com"
        // DeepL's context field: the lines before, as plain source text (not translated, not billed).
        val context = ctx.joinToString(" ") { it.s }
        val form = "text=${Net.enc(text)}&target_lang=${Net.enc(target)}" +
            if (context.isNotEmpty()) "&context=${Net.enc(context)}" else ""
        val res = Net.request(
            "$host/v2/translate", "POST",
            mapOf("Authorization" to "DeepL-Auth-Key $key", "Content-Type" to "application/x-www-form-urlencoded"),
            form.toByteArray(),
        )
        return JSONObject(String(res, Charsets.UTF_8)).getJSONArray("translations").getJSONObject(0).str("text")
    }

    /**
     * The AI reader for subtitles in the picture, as the extension's ocrAi: the
     * subtitle strip as a JPEG, the text back line for line ("" = no subtitle).
     * The model must accept images.
     */
    fun readImage(jpeg: ByteArray): List<String> {
        val p = aiModel() ?: throw IllegalStateException("Pick an AI model in Settings > Translation")
        val out = llmRaw(
            p,
            "You read subtitles from video frames. Answer with the subtitle text exactly as written, one line per " +
                "subtitle line, in its original language and script. No translation, no comments, no quotes, no dashes " +
                "added. If the image holds no subtitle text, answer NONE.",
            "The subtitle text in this image:", 300, android.util.Base64.encodeToString(jpeg, android.util.Base64.NO_WRAP),
        ).replace(Regex("^```[^\n]*\n?|\n?```$"), "").trim()
        if (out.isEmpty() || Regex("^NONE\\.?$", RegexOption.IGNORE_CASE).matches(out)) return emptyList()
        return out.lines().map { it.trim() }.filter { it.isNotEmpty() }
    }

    /** A word card from the AI model, as the extension's aiWordInfo. */
    data class WordInfo(
        val roman: String, val tr: String, val senses: List<Pair<String, List<String>>>,
        val example: String, val roots: String,
    )

    private val wordInfoCache = object : LinkedHashMap<String, WordInfo>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, WordInfo>?) = size > 200
    }

    /** The AI model word cards use: the one picked for word cards, or the translation model. */
    fun aiModel(): Providers.Tr? = Providers.tr(prefs.aiProvider.ifBlank { prefs.trProvider }).takeIf { it.kind == "llm" }

    /** Reading, meaning, senses, example and roots of [word] from the AI model, or null. */
    fun wordInfo(word: String, sl: String, tl: String): WordInfo? {
        val p = aiModel() ?: return null
        val k = "${p.id}|${prefs.model(p.id)}|$sl|$tl|$word"
        synchronized(wordInfoCache) { wordInfoCache[k] }?.let { return it }
        val from = Langs.en(sl)
        val to = Langs.en(tl)
        val system = "You give the pronunciation of $from words in Latin letters, the way a learner's dictionary " +
            "does (pinyin with tone marks for Chinese, Jyutping for Cantonese, Hepburn romaji for Japanese, Revised " +
            "Romanization for Korean, standard scholarly transliteration with vowels for Arabic, Hebrew, Persian and " +
            "the rest).\nFor the $from word you get, answer with ONLY a JSON object, no markdown:\n" +
            "{\"roman\": reading in Latin letters, \"tr\": the most common meaning in $to (1 to 4 words), " +
            "\"senses\": [{\"pos\": part of speech in $to, \"terms\": [up to 4 meanings in $to]}] (at most 3), " +
            "\"example\": one short $from example sentence with its $to translation in parentheses, " +
            "\"roots\": one or two sentences in $to on where the word comes from, to help remember it (its Ancient " +
            "Greek or Katharevousa root for Greek, Latin root for Romance languages, the characters and their " +
            "components for Chinese and Japanese kanji, the root letters for Arabic and Hebrew), or \"\" if unsure}\n" +
            "Never use em dashes."
        val raw = llmCall(p, system, word, 700, keepQuotes = true)
        val a = raw.indexOf('{')
        val b = raw.lastIndexOf('}')
        if (a < 0 || b <= a) return null
        val j = try { JSONObject(raw.substring(a, b + 1)) } catch (_: Exception) { return null }
        fun str(v: Any?, n: Int) = noDash(if (v == null || v == JSONObject.NULL) "" else v.toString()).trim().take(n)
        val senses = ArrayList<Pair<String, List<String>>>()
        j.optJSONArray("senses")?.let { arr ->
            for (i in 0 until minOf(arr.length(), 3)) {
                val o = arr.optJSONObject(i) ?: continue
                val t = o.optJSONArray("terms") ?: continue
                val terms = (0 until minOf(t.length(), 4)).map { str(t.opt(it), 60) }.filter { it.isNotBlank() }
                if (terms.isNotEmpty()) senses.add(str(o.opt("pos"), 40) to terms)
            }
        }
        val info = WordInfo(str(j.opt("roman"), 120), str(j.opt("tr"), 120), senses, str(j.opt("example"), 240), str(j.opt("roots"), 400))
        if (info.tr.isBlank() && info.roman.isBlank()) return null
        synchronized(wordInfoCache) { wordInfoCache[k] = info }
        return info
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
