package app.subtwin

/**
 * Many models think before every answer unless told not to: seconds per subtitle
 * line, paid for, and nothing gained on one line. What to send so that they answer
 * at once, from each provider's documentation (December 2026). A wrong guess costs one
 * refused request per model: Translator.fixFor then takes the next step down.
 */
object Thinking {

    /**
     * [effort]: reasoning_effort, "" = not sent. [switch]: the field that turns thinking
     * off, "" = none. [thinks]: the model thinks a little whatever is sent.
     */
    data class Quick(val effort: String = "", val switch: String = "", val thinks: Boolean = false)

    fun quick(base: String, model: String): Quick {
        val id = model.substringAfterLast('/').lowercase()
        val host = runCatching { java.net.URI(base).host.orEmpty().lowercase() }.getOrDefault("")
        fun at(vararg names: String) = names.any { host == it || host.endsWith(".$it") }
        // GPT-OSS (Groq and others) always thinks, and "low" is its least.
        if (id.contains("gpt-oss")) return Quick("low")
        return when {
            at("openai.com") -> when {
                // GPT-5.1 and later (GPT-6 too) take "none", the first GPT-5 models "minimal".
                Regex("^gpt-(5\\.\\d|6)").containsMatchIn(id) -> Quick("none")
                Regex("^gpt-5(-|$)").containsMatchIn(id) -> Quick("minimal")
                // o1 / o3 / o4-mini think by default and can spend the whole token budget on it.
                Regex("^o[1-9]").containsMatchIn(id) -> Quick("low")
                else -> Quick()
            }
            at("generativelanguage.googleapis.com") -> when {
                !id.startsWith("gemini") -> Quick()
                // Flash-Lite is at its least already.
                id.contains("flash-lite") -> Quick(thinks = true)
                id.contains("flash") && !id.contains("3.8") || id.contains("helium") -> Quick("minimal")
                else -> Quick("low")
            }
            at("x.ai") -> when {
                id.contains("non-reasoning") -> Quick()
                // The only Grok that can switch thinking off; the newer ones think at "high" by default.
                id.startsWith("grok-4.3") -> Quick("none")
                else -> Quick("low")
            }
            at("moonshot.ai", "moonshot.cn", "kimi.ai", "kimi.com") -> when {
                id.startsWith("kimi-k3") -> Quick("low")
                id.contains("code") -> Quick(thinks = true)
                id.startsWith("kimi-k2") -> Quick(switch = "thinking")
                else -> Quick()
            }
            at("z.ai", "bigmodel.cn") -> when {
                // These two always think.
                Regex("^glm-5\\.[34]").containsMatchIn(id) -> Quick("low")
                Regex("^glm-(4\\.[5-9]|5)").containsMatchIn(id) -> Quick(switch = "thinking")
                else -> Quick()
            }
            at("deepseek.com", "volces.com") -> Quick(switch = "thinking")
            // DashScope "flash" models think by default, which triples latency.
            at("aliyuncs.com", "siliconflow.com", "siliconflow.cn") -> Quick(switch = "enable_thinking")
            at("openrouter.ai") -> Quick("none")
            else -> Quick()
        }
    }

    /** The next effort to try after a server refused [effort], "" = send none. */
    fun next(effort: String): String = when (effort) {
        "none" -> "minimal"
        "minimal" -> "low"
        else -> ""
    }
}
