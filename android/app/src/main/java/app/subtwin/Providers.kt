package app.subtwin

/**
 * Translation and voice providers, mirrored from the extension's providers.js.
 * Order in every list: free first, then the global providers, then the ones
 * built for the Chinese market. Inside a group, best value for subtitles first.
 */
object Providers {

    enum class Tier { FREE, GLOBAL, CHINA }

    /**
     * kind: "google" = free Google endpoint (no key), "device" = the phone's own
     * translator (ML Kit), "llm" = OpenAI-compatible /chat/completions (Gemini through
     * its OpenAI-compatible endpoint; Claude through Anthropic's Messages API, see
     * Translator.isAnthropic), "deepl" = DeepL v2.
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
        /** Providers with a China and a global platform: (label, base URL, key page). */
        val sites: List<Site> = emptyList(),
        val modelNote: String = "",
    )

    data class Site(val label: String, val baseUrl: String, val keyUrl: String)

    val TRANSLATE = listOf(
        Tr("google", "Google Translate (free, no key)", "google", Tier.FREE, "https://translate.googleapis.com", "", needsKey = false),
        Tr("device", "Phone translator (free, offline)", "device", Tier.FREE, "", "", needsKey = false),
        Tr("custom", "Custom (OpenAI-compatible) / Local AI", "llm", Tier.FREE, "", "", needsKey = false, editableBase = true),
        // Local AI on a computer in the same Wi-Fi: "localhost" is the phone itself, so
        // the address needs the computer's own (for example http://192.168.1.10:11434/v1),
        // and Ollama must listen on the network (OLLAMA_HOST=0.0.0.0).
        Tr("ollama", "Ollama (local AI)", "llm", Tier.FREE, "http://192.168.1.10:11434/v1", "", needsKey = false, editableBase = true),
        Tr("lmstudio", "LM Studio (local AI)", "llm", Tier.FREE, "http://192.168.1.10:1234/v1", "", needsKey = false, editableBase = true),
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
            // Llama on Groq is enterprise-only since 2026-08 (extension 1.8.2): GPT-OSS,
            // asked for reasoning_effort "low" so the answer is not spent on thinking.
            "https://api.groq.com/openai/v1", "openai/gpt-oss-20b",
            listOf("openai/gpt-oss-20b", "openai/gpt-oss-120b"), "https://console.groq.com/keys"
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
            "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "qwen-flash",
            listOf("qwen-flash", "qwen3.7-flash"),
            "https://modelstudio.console.alibabacloud.com/?tab=model#/api-key",
            sites = listOf(
                Site("China", "https://dashscope.aliyuncs.com/compatible-mode/v1", "https://bailian.console.aliyun.com/?tab=model#/api-key"),
                Site("Global", "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "https://modelstudio.console.alibabacloud.com/?tab=model#/api-key"),
            )
        ),
        Tr(
            "deepseek", "DeepSeek", "llm", Tier.CHINA,
            "https://api.deepseek.com/v1", "deepseek-flash", listOf("deepseek-flash", "deepseek-v4-pro"),
            "https://platform.deepseek.com/api_keys"
        ),
        Tr(
            "glm", "Zhipu GLM", "llm", Tier.CHINA, "https://api.z.ai/api/paas/v4", "",
            keyUrl = "https://z.ai/manage-apikey/apikey-list",
            sites = listOf(
                Site("China", "https://open.bigmodel.cn/api/paas/v4", "https://bigmodel.cn/usercenter/apikeys"),
                Site("Global", "https://api.z.ai/api/paas/v4", "https://z.ai/manage-apikey/apikey-list"),
            )
        ),
        Tr(
            "kimi", "Kimi (Moonshot)", "llm", Tier.CHINA, "https://api.moonshot.ai/v1", "",
            keyUrl = "https://platform.kimi.ai/console/api-keys",
            sites = listOf(
                Site("China", "https://api.moonshot.cn/v1", "https://platform.kimi.com/console/api-keys"),
                Site("Global", "https://api.moonshot.ai/v1", "https://platform.kimi.ai/console/api-keys"),
            )
        ),
        Tr(
            "doubao", "Doubao (Volcengine Ark)", "llm", Tier.CHINA, "https://ark.cn-beijing.volces.com/api/v3", "",
            keyUrl = "https://console.volcengine.com/ark/region:ark+cn-beijing/apikey",
            modelNote = "Doubao needs your endpoint ID (ep-...) or a model name from the Ark console."
        ),
        Tr(
            "siliconflow", "SiliconFlow", "llm", Tier.CHINA, "https://api.siliconflow.com/v1", "",
            keyUrl = "https://cloud.siliconflow.com/account/ak",
            sites = listOf(
                Site("China", "https://api.siliconflow.cn/v1", "https://cloud.siliconflow.cn/account/ak"),
                Site("Global", "https://api.siliconflow.com/v1", "https://cloud.siliconflow.com/account/ak"),
            )
        ),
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
        /** Suggested voices, shown as a tappable list under the voice field. */
        val voices: List<String> = emptyList(),
        val models: List<String> = emptyList(),
        val sites: List<Site> = emptyList(),
        /** Azure: the server field holds the resource's region (westeurope) or its full host. */
        val needsRegion: Boolean = false,
        /** Google Cloud TTS picks the model from the voice: no model field. */
        val hasModel: Boolean = true,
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
            "grok-tts", "Grok Voice", "grok-tts", Tier.GLOBAL,
            // The address in xAI's own API reference. The key is the one Grok translation uses.
            "https://api.x.ai", "", "eve", keyUrl = "https://console.x.ai/",
            voices = listOf(
                "eve", "ara", "rex", "sal", "leo", "altair", "atlas", "aurora", "carina", "castor", "celeste", "cosmo",
                "helios", "helix", "iris", "kepler", "liora", "lumen", "luna", "lux", "naksh", "orion", "perseus",
                "rigel", "sirius", "ursa", "zagan", "zenith",
            ),
            hasModel = false,
        ),
        Tts(
            "google-tts", "Google Cloud TTS (Chirp 3 HD)", "google-tts", Tier.GLOBAL,
            "https://texttospeech.googleapis.com", "", "Kore", keyUrl = "https://console.cloud.google.com/apis/credentials",
            // Chirp 3 HD family names: the language is added from the line being read.
            voices = listOf(
                "Kore", "Aoede", "Leda", "Zephyr", "Despina", "Callirrhoe", "Autonoe", "Erinome", "Gacrux", "Sulafat",
                "Puck", "Charon", "Fenrir", "Orus", "Iapetus", "Enceladus", "Algenib", "Achird", "Schedar", "Umbriel",
            ),
            hasModel = false,
        ),
        Tts(
            "azure-speech", "Azure Speech", "azure-speech", Tier.GLOBAL,
            "", "", "en-US-AvaMultilingualNeural",
            keyUrl = "https://portal.azure.com/#create/Microsoft.CognitiveServicesSpeechServices",
            // Multilingual voices follow the language of the text.
            voices = listOf(
                "en-US-AvaMultilingualNeural", "en-US-AndrewMultilingualNeural", "en-US-EmmaMultilingualNeural",
                "en-US-BrianMultilingualNeural", "zh-CN-XiaoxiaoMultilingualNeural", "zh-CN-YunfanMultilingualNeural",
                "ja-JP-MasaruMultilingualNeural", "ko-KR-HyunsuMultilingualNeural", "de-DE-SeraphinaMultilingualNeural",
                "fr-FR-VivienneMultilingualNeural", "es-ES-ArabellaMultilingualNeural", "it-IT-IsabellaMultilingualNeural",
            ),
            needsRegion = true, hasModel = false,
        ),
        Tts(
            "elevenlabs", "ElevenLabs", "elevenlabs", Tier.GLOBAL,
            "https://api.elevenlabs.io", "eleven_multilingual_v2", "", keyUrl = "https://elevenlabs.io/app/settings/api-keys",
            models = listOf("eleven_multilingual_v2", "eleven_turbo_v2_5", "eleven_flash_v2_5", "eleven_v3"),
        ),
        Tts(
            "speechify", "Speechify", "speechify", Tier.GLOBAL,
            "https://api.speechify.ai", "simba-3.5", "geffen_32", keyUrl = "https://platform.speechify.ai/api-keys",
            voices = listOf("geffen_32", "george", "henry", "carly", "sabrina"),
            models = listOf("simba-3.5", "simba-3.2", "simba-3.0"),
        ),
        Tts(
            "fish-audio", "Fish Audio", "fish-audio", Tier.GLOBAL,
            "https://api.fish.audio", "s3-pro", "9a9cf47702da476aa4629e2506d4a857", keyUrl = "https://fish.audio/app/api-keys/",
            voices = listOf("9a9cf47702da476aa4629e2506d4a857", "ca3007f96ae7499ab87d27ea3599956a"),
            models = listOf("s3-pro", "s2.1-pro", "s2-pro", "s1"),
        ),
        Tts(
            "soniox", "Soniox", "soniox", Tier.GLOBAL,
            "https://tts-rt.soniox.com", "tts-rt-v2", "Maya", keyUrl = "https://console.soniox.com",
            voices = listOf(
                "Maya", "Daniel", "Noah", "Nina", "Emma", "Jack", "Adrian", "Claire", "Grace", "Owen", "Mina", "Kenji",
                "Rafael", "Mateo", "Lucia", "Sofia", "Oliver", "Arthur", "Isla", "Victoria", "Cooper", "Mason", "Ruby",
                "Elise", "Arjun", "Rohan", "Priya", "Meera",
            ),
            models = listOf("tts-rt-v2"),
        ),
        Tts(
            "qwen-tts", "Alibaba Qwen-TTS", "qwen-tts", Tier.CHINA,
            "https://dashscope.aliyuncs.com", "qwen3-tts-flash", "Cherry",
            keyUrl = "https://bailian.console.aliyun.com/?apiKey=1",
            // Mandarin voices of both genders, international ones, and the dialects.
            voices = listOf(
                "Cherry", "Serena", "Ethan", "Chelsie", "Momo", "Vivian", "Moon", "Kai", "Neil", "Jennifer", "Ryan",
                "Katerina", "Dylan", "Jada", "Sunny", "Eric", "Rocky", "Kiki", "Li", "Peter",
            ),
            models = listOf("qwen3-tts-flash", "qwen3-tts-instruct-flash", "qwen-tts"),
            sites = listOf(
                Site("China", "https://dashscope.aliyuncs.com", "https://bailian.console.aliyun.com/?apiKey=1"),
                Site("Global", "https://dashscope-intl.aliyuncs.com", "https://modelstudio.console.alibabacloud.com/?tab=model#/api-key"),
            ),
        ),
    )

    /** The name of a translation or voice service. */
    fun name(id: String) = TRANSLATE.firstOrNull { it.id == id }?.name ?: SPEECH.firstOrNull { it.id == id }?.name ?: id

    fun tts(id: String) = SPEECH.firstOrNull { it.id == id } ?: SPEECH[0]
}
