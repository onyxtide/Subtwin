# Provider order and recommended models

Every provider list in Subtwin (translation and Spoken Captions) is shown in
three groups:

1. **Free and local**: your own server or a model on this computer. Nothing to pay.
2. **Global providers**: the well-known international APIs.
3. **China market**: providers built for the Chinese market (they work abroad too).

Inside each group the order is best value first: price for short subtitle
lines together with translation quality. The model marked "recommended" in
each provider is the default for new setups; "List models with my key" always
shows everything your key can use.

Prices checked on 2026-12-11 (USD per 1M tokens, input / output; TTS per 1M
characters unless noted). They change often: check the provider's own page.

## Translation

| Group | Provider | Recommended model | Price | Free tier |
|---|---|---|---|---|
| Free | Custom (OpenAI-compatible), Ollama, LM Studio | your choice | free | yes |
| Global | Google Gemini | gemini-flash-lite-latest | about $0.25 / $1.50 (Flash-Lite) | yes |
| Global | Anthropic Claude | claude-haiku-5-5 | from $0.10 / $0.50 | small starter credit |
| Global | OpenAI | gpt-6-luna | $0.10 / $0.50 | limited |
| Global | Groq | llama-3.3-70b-versatile | gpt-oss-20b $0.17 / $0.36 | yes, rate limited |
| Global | Mistral | mistral-small-latest | about $0.15 / $0.60 | no API free tier |
| Global | DeepL | (translation API) | per character | DeepL API Free |
| Global | OpenRouter | many | varies | free variants |
| Global | xAI Grok | grok-4.7 | $2 / $6 | no |
| China | Alibaba Model Studio | qwen-flash | among the cheapest | new-user tokens |
| China | DeepSeek | deepseek-flash | $0.15 / $0.60 off-peak, $0.30 / $1.20 peak | no |
| China | Zhipu GLM, Kimi, Doubao, SiliconFlow | from your key | varies | some |

## Spoken Captions (TTS)

Since 1.5 the extension shows no "free tier" labels on voice providers:
vendors change those allowances often. Check the provider's pricing page.

| Group | Provider | Default | Price |
|---|---|---|---|
| Free | Your browser's own voices, Custom (OpenAI-compatible) | | free |
| Global | Gemini TTS | gemini-3.8-flash-lite-tts | $0.50 text + $6 audio per 1M tokens (2026), double from 2027 |
| Global | Google Cloud TTS | Chirp 3 HD | $30 |
| Global | Azure Speech | Multilingual neural, MAI-Voice 2.1 and 2.1 Flash (preview) | about $15 (neural) |
| Global | OpenAI TTS | gpt-4o-mini-tts | token billed; tts-1 $15. Shuts down 2027-01-06 |
| Global | Grok Voice | 28 built-in voices (20 official languages; others use auto-detect) | $15 |
| Global | ElevenLabs | Multilingual v2 | $40 to $80 |
| Global | Speechify | simba-3.5 (48 languages) | see speechify.ai/text-to-speech-api |
| Global | Fish Audio | s3-pro | see fish.audio |
| Global | Soniox | tts-rt-v2 (60+ languages) | about $0.70 per hour of speech |
| China | Qwen-TTS | qwen3-tts-flash | |

Grok Voice (xAI / SpaceXSI Text to Speech) officially supports 20 BCP-47 languages (`en`, `ar-EG`, `ar-SA`, `ar-AE`, `bn`, `zh`, `fr`, `de`, `hi`, `id`, `it`, `ja`, `ko`, `pt-BR`, `pt-PT`, `ru`, `es-MX`, `es-ES`, `tr`, `vi`). Other languages fall back to `auto` (auto-detect), so pronunciation quality may vary.

MAI-Voice 2.1 (Microsoft, public preview) is reached through Azure Speech with the same key: pick a Harper or Grant MAI voice. It speaks 24 locales (Chinese, Spanish as es-MX, Korean, Russian, Hindi, Thai and more, but not Greek, Japanese or Arabic); for other languages the Multilingual default voice speaks. MAI-Transcribe is speech-to-text, so it is not a voice provider.

Note: OpenAI retires tts-1, tts-1-hd and gpt-4o-mini-tts on 2027-01-06; its
replacement is a Realtime model, which Subtwin does not speak yet.

## Sources

- Vendor pages: aistudio.google.com/docs/pricing and /docs/speech-generation,
  developers.openai.com/api/docs/deprecations and /models,
  platform.claude.com/docs/en/models/overview, console.groq.com/docs/models,
  docs.mistral.ai models overview, docs.grok.com/developers/models,
  api-docs.deepseek.com/quick_start/pricing.
- Comparison pages (not vendors): morphllm.com/llm-api, modelgrep.com/pricing,
  assemblyai.com/blog/tts-api-pricing, texttolab.com/pricing.
