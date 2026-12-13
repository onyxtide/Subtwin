package app.subtwin

/**
 * Translation and voice providers, mirrored from the extension's providers.js.
 * Order in every list: free first, then the global providers, then the ones
 * built for the Chinese market. Inside a group, best value for subtitles first.
 */
object Providers {

    enum class Tier { FREE, GLOBAL, CHINA }

    /**
     * kind: "google" = free Google endpoint (no key), "llm" = OpenAI-compatible
     * /chat/completions, "deepl" = DeepL v2.
     */
    data class Tr(
        val id: String,
        val name: String,
        val kind: String,
        val tier: Tier,
        val baseUrl: String,
        val defaultModel: String,
        val models: List<String> = emptyList(),
        val keyUrl: String = "",
        val needsKey: Boolean = true,
        val editableBase: Boolean = false,
    )

    val TRANSLATE = listOf(
        Tr("google", "Google Translate (free, no key)", "google", Tier.FREE, "https://translate.googleapis.com", "", needsKey = false),
        Tr("custom", "Custom (OpenAI-compatible) / Local AI", "llm", Tier.FREE, "", "", needsKey = false, editableBase = true),
        Tr(
            "gemini", "Google Gemini", "llm", Tier.GLOBAL,
            "https://generativelanguage.googleapis.com/v1beta/openai", "gemini-flash-lite-latest",
            listOf("gemini-flash-lite-latest", "gemini-flash-latest"), "https://aistudio.google.com/apikey"
        ),
        Tr(
            "claude", "Anthropic Claude", "llm", Tier.GLOBAL,
            "https://api.anthropic.com/v1", "claude-haiku-5-5",
            listOf("claude-haiku-5-5", "claude-sonnet-5-5"), "https://platform.claude.com/settings/keys"
        ),
        Tr(
            "openai", "OpenAI", "llm", Tier.GLOBAL,
            "https://api.openai.com/v1", "gpt-6-luna",
            listOf("gpt-6-luna", "gpt-6.1-terra"), "https://platform.openai.com/api-keys"
        ),
        Tr(
            "groq", "Groq", "llm", Tier.GLOBAL,
            "https://api.groq.com/openai/v1", "llama-3.3-70b-versatile", keyUrl = "https://console.groq.com/keys"
        ),
        Tr(
            "mistral", "Mistral AI", "llm", Tier.GLOBAL,
            "https://api.mistral.ai/v1", "mistral-small-latest", keyUrl = "https://console.mistral.ai/api-keys"
        ),
        Tr("deepl", "DeepL", "deepl", Tier.GLOBAL, "https://api-free.deepl.com", "", keyUrl = "https://www.deepl.com/your-account/keys"),
        Tr("openrouter", "OpenRouter", "llm", Tier.GLOBAL, "https://openrouter.ai/api/v1", "", keyUrl = "https://openrouter.ai/keys"),
        Tr("grok", "xAI Grok", "llm", Tier.GLOBAL, "https://api.x.ai/v1", "", keyUrl = "https://console.x.ai/"),
        Tr(
            "qwen", "Alibaba Qwen (Model Studio)", "llm", Tier.CHINA,
            "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "qwen-flash"
        ),
        Tr(
            "deepseek", "DeepSeek", "llm", Tier.CHINA,
            "https://api.deepseek.com/v1", "deepseek-flash", listOf("deepseek-flash", "deepseek-v4-pro"),
            "https://platform.deepseek.com/api_keys"
        ),
        Tr("glm", "Zhipu GLM", "llm", Tier.CHINA, "https://api.z.ai/api/paas/v4", ""),
        Tr("kimi", "Kimi (Moonshot)", "llm", Tier.CHINA, "https://api.moonshot.ai/v1", ""),
        Tr("doubao", "Doubao (Volcengine Ark)", "llm", Tier.CHINA, "https://ark.cn-beijing.volces.com/api/v3", ""),
        Tr("siliconflow", "SiliconFlow", "llm", Tier.CHINA, "https://api.siliconflow.com/v1", ""),
    )

    fun tr(id: String) = TRANSLATE.firstOrNull { it.id == id } ?: TRANSLATE[0]

    /** Providers that can answer free-form questions (word card "Ask AI"). */
    val AI = TRANSLATE.filter { it.kind == "llm" }

    // ---- voices (Spoken Captions) ----

    data class Tts(
        val id: String,
        val name: String,
        val kind: String,
        val tier: Tier,
        val baseUrl: String,
        val defaultModel: String,
        val defaultVoice: String,
        val needsKey: Boolean = true,
        val editableBase: Boolean = false,
        val keyUrl: String = "",
    )

    val SPEECH = listOf(
        Tts("phone", "Your phone's own voices (free)", "phone", Tier.FREE, "", "", "", needsKey = false),
        Tts("custom-speech", "Custom (OpenAI-compatible) / Local AI", "openai-speech", Tier.FREE, "", "tts-1", "alloy", needsKey = false, editableBase = true),
        Tts(
            "gemini-tts", "Gemini TTS", "gemini-tts", Tier.GLOBAL,
            "https://generativelanguage.googleapis.com/v1beta", "gemini-3.8-flash-lite-tts", "Kore",
            keyUrl = "https://aistudio.google.com/apikey"
        ),
        Tts(
            "openai-tts", "OpenAI TTS", "openai-speech", Tier.GLOBAL,
            "https://api.openai.com/v1", "gpt-4o-mini-tts", "alloy", keyUrl = "https://platform.openai.com/api-keys"
        ),
        Tts(
            "elevenlabs", "ElevenLabs", "elevenlabs", Tier.GLOBAL,
            "https://api.elevenlabs.io", "eleven_multilingual_v2", "", keyUrl = "https://elevenlabs.io/app/settings/api-keys"
        ),
    )

    fun tts(id: String) = SPEECH.firstOrNull { it.id == id } ?: SPEECH[0]
}
