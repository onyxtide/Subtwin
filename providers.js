// providers.js: BYO-key translation providers (shared by the service worker,
// the popup and the options page). Loaded via importScripts() in background.js
// and plain <script> tags elsewhere, so it must stay dependency-free and assign
// onto the global.
//
// "kind" picks the adapter:
//   "llm"   -> OpenAI-compatible /chat/completions (numbered-line batch protocol)
//   "deepl" -> DeepL v2 REST (natively batched, free/pro endpoint from the key)
//
// origin is what we ask for at runtime (chrome.permissions.request); it MUST be
// declared in manifest.optional_host_permissions or the request is rejected.
//
// extraHeaders / extraBody are per-provider request additions. extraBody exists
// for one reason: several Chinese endpoints default their "flash" models into
// chain-of-thought mode, which triples latency and can return an empty content
// field. DashScope takes enable_thinking:false to turn it off, measured on
// deepseek-v4-flash: 7.2s -> 1.8s for the same six-line batch, identical output
// (R3-S3, 2026-07-25). Never send it to a provider that has not been checked:
// OpenAI rejects unknown body params outright.
//
// models[] is a SHORT curated list for the dropdown, and only for providers we
// have actually run. Everything else ships empty on purpose: the options page
// fills the list from the user's own key via GET /models, which cannot go stale
// the way a hard-coded default does (gemini-2.0-flash was already answering 429
// on free keys by the time we tested it).
//
// tint/initials drive the placeholder monogram tile in the options list until a
// real brand mark is added in provider-icons.js.

(function (root) {
  "use strict";

  const PROVIDERS = [
    {
      id: "deepseek", name: "DeepSeek", short: "DeepSeek", kind: "llm",
      baseUrl: "https://api.deepseek.com/v1",
      origin: "https://api.deepseek.com",
      // deepseek-chat left the price list in 2026; deepseek-flash is V4.1 Flash.
      // Both ids are on DeepSeek's price list (checked 2026-12-14). No per-minute
      // cap, only concurrency (2500 for Flash), which subtitles never reach.
      defaultModel: "deepseek-flash",
      models: ["deepseek-flash", "deepseek-v4-pro"],
      keyUrl: "https://platform.deepseek.com/api_keys",
      pricingUrl: "https://api-docs.deepseek.com/quick_start/pricing",
      tint: "#4D6BFE", initials: "DS"
    },
    {
      id: "openai", name: "OpenAI", short: "OpenAI", kind: "llm",
      baseUrl: "https://api.openai.com/v1",
      origin: "https://api.openai.com",
      // Both on Chat Completions per OpenAI's model pages (checked 2026-12-14).
      // They reason by default (effort medium) and then refuse any temperature
      // but 1: background.js asks for reasoning_effort "none", which is also
      // what keeps a line under a second. Luna: $0.10/$0.50, 5,000 RPM at the
      // first paid tier.
      defaultModel: "gpt-6-luna",
      models: ["gpt-6-luna", "gpt-6.1-terra"],
      keyUrl: "https://platform.openai.com/api-keys",
      pricingUrl: "https://openai.com/api/pricing/",
      tint: "#10A37F", initials: "AI"
    },
    {
      id: "gemini", freeTier: true, name: "Google Gemini", short: "Gemini", kind: "llm",
      // Gemini speaks OpenAI's shape on this sub-path only.
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      origin: "https://generativelanguage.googleapis.com",
      // "…-latest" tracks the current flash model. Pinning a version is how the
      // default goes stale: gemini-2.0-flash answers 429 "quota exceeded" on a
      // free key (verified R3-S3), which reads to the user as a broken add-on.
      // Flash-Lite first: subtitles are short lines, and Lite has the lowest
      // price with a free tier. The "-latest" aliases follow Google's current
      // models, so this list does not go stale.
      // Named versions, not "-latest" aliases: Google's model page (2026-10-28)
      // no longer documents a Flash-Lite alias. 3.1 Flash-Lite is stable and on
      // the free tier per the pricing page; 3.5 Flash-Lite is the newer stable.
      defaultModel: "gemini-3.1-flash-lite",
      models: ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"],
      keyUrl: "https://aistudio.google.com/apikey",
      pricingUrl: "https://ai.google.dev/gemini-api/docs/pricing",
      tint: "#4285F4", initials: "G"
    },
    {
      id: "claude", name: "Anthropic Claude", short: "Claude", kind: "llm",
      baseUrl: "https://api.anthropic.com/v1",
      origin: "https://api.anthropic.com",
      // Haiku 5.5: top-tier translation at about the price of the small models.
      defaultModel: "claude-haiku-5-5",
      models: ["claude-haiku-5-5", "claude-sonnet-5-5"],
      keyUrl: "https://platform.claude.com/settings/keys",
      pricingUrl: "https://platform.claude.com/docs/en/about-claude/pricing",
      // Spoken to in Anthropic's own Messages API (POST /messages, x-api-key,
      // anthropic-version), not the OpenAI-compatible layer: that layer passed
      // our temperature through, and Haiku 5.5 / Sonnet 5.5 answer a 400 to any
      // non-default sampling value, which the user saw as "the endpoint refused
      // the request". background.js builds the request from this flag.
      protocol: "anthropic",
      // Anthropic blocks browser-originated calls unless this opt-in is present
      // (the worker's fetch still carries the extension's Origin).
      extraHeaders: { "anthropic-dangerous-direct-browser-access": "true" },
      tint: "#D97757", initials: "C"
    },
    {
      id: "grok", name: "xAI Grok", short: "Grok", kind: "llm",
      baseUrl: "https://api.x.ai/v1",
      origin: "https://api.x.ai",
      defaultModel: "",
      models: [],
      keyUrl: "https://console.x.ai/",
      pricingUrl: "https://docs.x.ai/developers/pricing",
      tint: "#5A5A5A", initials: "X"
    },
    {
      id: "kimi", name: "Kimi (Moonshot)", short: "Kimi", kind: "llm",
      sites: [
        { host: "api.moonshot.cn", nameKey: "byoSiteCn", baseUrl: "https://api.moonshot.cn/v1",
          origin: "https://api.moonshot.cn",
          keyUrl: "https://platform.kimi.com/console/api-keys",
          pricingUrl: "https://platform.kimi.com/docs/pricing/chat" },
        { host: "api.moonshot.ai", nameKey: "byoSiteGlobal", baseUrl: "https://api.moonshot.ai/v1",
          origin: "https://api.moonshot.ai",
          keyUrl: "https://platform.kimi.ai/console/api-keys",
          pricingUrl: "https://platform.kimi.ai/docs/pricing/chat" }
      ],
      altOrigins: ["https://api.moonshot.ai"],
      baseUrl: "https://api.moonshot.cn/v1",
      origin: "https://api.moonshot.cn",
      defaultModel: "",
      models: [],
      keyUrl: "https://platform.kimi.com/console/api-keys",
      pricingUrl: "https://platform.kimi.com/docs/pricing/chat",
      tint: "#1F2937", initials: "K"
    },
    {
      id: "glm", name: "智谱 GLM", nameKey: "provGlm", short: "GLM", kind: "llm",
      sites: [
        { host: "open.bigmodel.cn", nameKey: "byoSiteCn", baseUrl: "https://open.bigmodel.cn/api/paas/v4",
          origin: "https://open.bigmodel.cn",
          keyUrl: "https://bigmodel.cn/usercenter/apikeys",
          pricingUrl: "https://bigmodel.cn/pricing" },
        { host: "api.z.ai", nameKey: "byoSiteGlobal", baseUrl: "https://api.z.ai/api/paas/v4",
          origin: "https://api.z.ai",
          keyUrl: "https://z.ai/manage-apikey/apikey-list",
          pricingUrl: "https://docs.z.ai/guides/overview/pricing" }
      ],
      altOrigins: ["https://api.z.ai"],
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      origin: "https://open.bigmodel.cn",
      defaultModel: "",
      models: [],
      keyUrl: "https://bigmodel.cn/usercenter/apikeys",
      pricingUrl: "https://bigmodel.cn/pricing",
      tint: "#3859FF", initials: "智"
    },
    {
      id: "qwen", name: "Alibaba 百炼 (Qwen / DeepSeek)", nameKey: "provQwen",
      sites: [
        { host: "dashscope.aliyuncs.com", nameKey: "byoSiteCn",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          origin: "https://dashscope.aliyuncs.com",
          keyUrl: "https://bailian.console.aliyun.com/?tab=model#/api-key",
          pricingUrl: "https://help.aliyun.com/zh/model-studio/model-pricing" },
        { host: "dashscope-intl.aliyuncs.com", nameKey: "byoSiteGlobal",
          baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
          origin: "https://dashscope-intl.aliyuncs.com",
          keyUrl: "https://modelstudio.console.alibabacloud.com/?tab=model#/api-key",
          pricingUrl: "https://www.alibabacloud.com/help/en/model-studio/model-pricing" }
      ],
      altOrigins: ["https://dashscope-intl.aliyuncs.com"],
      short: "百炼", shortKey: "provQwenShort", kind: "llm",
      // The generic host serves workspace-scoped ("sk-ws-…") Bailian keys too,
      // verified R3-S3, so users never need the custom-endpoint path for it.
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      origin: "https://dashscope.aliyuncs.com",
      // The one fast model on Model Studio's own list (updated 2026-12-09).
      // qwen-flash, qwen3.7-flash and deepseek-v4-flash are no longer on it, so
      // they are not offered: "Fetch models" shows the rest for this key.
      defaultModel: "qwen3.8-flash",
      models: ["qwen3.8-flash"],
      keyUrl: "https://bailian.console.aliyun.com/?tab=model#/api-key",
      pricingUrl: "https://help.aliyun.com/zh/model-studio/model-pricing",
      extraBody: { enable_thinking: false },
      tint: "#FF6A00", initials: "百"
    },
    {
      id: "doubao", name: "豆包 (火山方舟)", nameKey: "provDoubao",
      short: "豆包", shortKey: "provDoubaoShort", kind: "llm",
      baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
      origin: "https://ark.cn-beijing.volces.com",
      // Ark takes an endpoint id (ep-...) rather than a public model name.
      // The field said "model name" and offered to fetch a list, and neither is
      // what this provider wants, so the box says what to paste instead. A
      // literal, not a phrase: an endpoint id looks the same in every language.
      defaultModel: "",
      modelPlaceholder: "ep-20260101120000-abcde",
      // …and the line under the box has to agree with it. That line is shared
      // by every provider with no list to fetch, and it ends "or just type the
      // name", so the box showed an endpoint id while the sentence beneath
      // asked for a name, and a reader who trusts sentences over placeholders
      // typed a public model name that this provider does not answer to.
      modelIsEndpointId: true,
      models: [],
      keyUrl: "https://console.volcengine.com/ark/region:ark+cn-beijing/apikey",
      pricingUrl: "https://www.volcengine.com/docs/82379/1544106",
      tint: "#1664FF", initials: "豆"
    },
    {
      id: "siliconflow", name: "SiliconFlow 硅基流动", nameKey: "provSiliconflow", short: "SiliconFlow", kind: "llm",
      // SiliconFlow runs two independent platforms: a China site billed in RMB
      // and a global one, with separate registrations. A key from one is not
      // accepted by the other, which is how an overseas reader's perfectly
      // good key came back refused: the address was hard-coded to the China
      // site. Same story for the three below.
      sites: [
        { host: "api.siliconflow.cn", nameKey: "byoSiteCn", baseUrl: "https://api.siliconflow.cn/v1",
          origin: "https://api.siliconflow.cn",
          keyUrl: "https://cloud.siliconflow.cn/account/ak",
          pricingUrl: "https://siliconflow.cn/pricing" },
        { host: "api.siliconflow.com", nameKey: "byoSiteGlobal", baseUrl: "https://api.siliconflow.com/v1",
          origin: "https://api.siliconflow.com",
          keyUrl: "https://cloud.siliconflow.com/account/ak",
          pricingUrl: "https://www.siliconflow.com/pricing" }
      ],
      altOrigins: ["https://api.siliconflow.com"],
      baseUrl: "https://api.siliconflow.cn/v1",
      origin: "https://api.siliconflow.cn",
      defaultModel: "",
      models: [],
      keyUrl: "https://cloud.siliconflow.cn/account/ak",
      pricingUrl: "https://siliconflow.cn/pricing",
      tint: "#6E56CF", initials: "SF"
    },
    {
      id: "mistral", name: "Mistral AI", short: "Mistral", kind: "llm",
      baseUrl: "https://api.mistral.ai/v1",
      origin: "https://api.mistral.ai",
      // No suggestion: Mistral's model list (2026-12-14) no longer names the
      // "-latest" aliases we shipped, and nothing else here has been checked.
      // "Fetch models" lists what this key can use.
      defaultModel: "",
      models: [],
      keyUrl: "https://console.mistral.ai/api-keys",
      pricingUrl: "https://mistral.ai/pricing#api-pricing",
      tint: "#FA520F", initials: "M"
    },
    {
      // Groq serves open models very fast on its own chips. Llama left the
      // free and developer plans on 2026-08-16, and the free plan is now 10
      // requests a minute and 100 a day: an episode or two, not a free tier
      // worth a badge. GPT-OSS answers at ~1,000 tokens/s; background.js asks
      // it for reasoning_effort "low".
      id: "groq", name: "Groq", short: "Groq", kind: "llm",
      baseUrl: "https://api.groq.com/openai/v1",
      origin: "https://api.groq.com",
      defaultModel: "openai/gpt-oss-20b",
      models: ["openai/gpt-oss-20b", "openai/gpt-oss-120b"],
      keyUrl: "https://console.groq.com/keys",
      pricingUrl: "https://groq.com/pricing",
      tint: "#F55036", initials: "GQ"
    },
    {
      id: "openrouter", freeTier: true, name: "OpenRouter", short: "OpenRouter", kind: "llm",
      baseUrl: "https://openrouter.ai/api/v1",
      origin: "https://openrouter.ai",
      defaultModel: "",
      models: [],
      keyUrl: "https://openrouter.ai/keys",
      pricingUrl: "https://openrouter.ai/pricing",
      tint: "#6467F2", initials: "OR"
    },
    {
      id: "deepl", name: "DeepL", short: "DeepL", kind: "deepl",
      // Endpoint is picked from the key itself (":fx" suffix = Free tier), so
      // both origins ship in the whitelist and baseUrl is informational.
      baseUrl: "https://api-free.deepl.com",
      origin: "https://api-free.deepl.com",
      altOrigins: ["https://api.deepl.com"],
      defaultModel: "",
      models: [],
      keyUrl: "https://www.deepl.com/pro-api",
      pricingUrl: "https://www.deepl.com/pro",
      tint: "#0F2B46", initials: "DL"
    },
    {
      // The local-model path with the address already filled in. It is the
      // custom endpoint's most common destination by far (issue #4), and
      // asking someone to type http://localhost:11434/v1 is asking them to
      // know the port, the /v1, and that Ollama speaks OpenAI's dialect.
      //
      // Fixed address on purpose: byoBaseUrl is one key for the whole
      // extension, so a second editable endpoint would fight the custom one
      // for it. Ollama on another port is what Custom is still there for:
      // the guide says so.
      id: "ollama", name: "Ollama（本机）", nameKey: "provOllama", short: "Ollama", kind: "llm",
      // The guide has one local-model walkthrough, and it is Ollama's: the
      // address, the OLLAMA_ORIGINS line everybody trips over, which models
      // are worth running. A second section under its own name would be the
      // same page written twice.
      guideAnchor: "local",
      baseUrl: "http://localhost:11434/v1",
      origin: "http://localhost:11434",
      // Nothing to authenticate with: Ollama ignores auth, and an empty key
      // here means "send no Authorization header", not "not set up yet".
      noKey: true,
      localServer: true,
      defaultModel: "",
      models: [],
      keyUrl: "",
      pricingUrl: "",
      tint: "#1F2937", initials: "OL"
    },
    {
      // Ollama's sibling: LM Studio's local server speaks the same OpenAI
      // dialect on port 1234 once "Start server" is pressed in the app.
      id: "lmstudio", name: "LM Studio (local)", nameKey: "provLmStudio", short: "LM Studio", kind: "llm",
      guideAnchor: "local",
      baseUrl: "http://localhost:1234/v1",
      origin: "http://localhost:1234",
      noKey: true,
      localServer: true,
      defaultModel: "",
      models: [],
      keyUrl: "",
      pricingUrl: "",
      tint: "#4338CA", initials: "LM"
    },
    {
      id: "custom", name: "Custom (OpenAI-compatible)", nameKey: "byoCustom",
      kind: "llm",
      custom: true,
      short: "Custom", shortKey: "byoCustom",
      baseUrl: "",
      origin: "",
      defaultModel: "",
      models: [],
      keyUrl: "",
      pricingUrl: "",
      // Slate, not the plain grey it shared with Grok: the two sat in the
      // list as the same colourless tile (the icon review, 2026-08-28).
      tint: "#5C6B7A", initials: "…"
    }
  ];

  // The order every list shows, in three groups: free first (your own
  // server or a local model), then the global providers, then the ones built
  // for the Chinese market. Inside a group, best value for subtitles first
  // (price and translation quality as of 2026-12; see docs/providers.md).
  const TIERS = {
    free: ["custom", "ollama", "lmstudio"],
    global: ["gemini", "claude", "openai", "groq", "mistral", "deepl", "openrouter", "grok"],
    china: ["qwen", "deepseek", "glm", "kimi", "doubao", "siliconflow"]
  };
  const ORDER = [].concat(TIERS.free, TIERS.global, TIERS.china);
  for (const p of PROVIDERS) {
    p.tier = Object.keys(TIERS).find((k) => TIERS[k].includes(p.id)) || "global";
  }
  PROVIDERS.sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));

  const BY_ID = Object.create(null);
  for (const p of PROVIDERS) BY_ID[p.id] = p;

  function get(id) { return BY_ID[id] || null; }

  // Every origin we may ever ask for, for the manifest whitelist + audits.
  function allOrigins() {
    const out = [];
    for (const p of PROVIDERS) {
      if (p.origin) out.push(p.origin);
      if (p.altOrigins) out.push(...p.altOrigins);
    }
    return out;
  }

  // Everything we would request for one provider, as match patterns. DeepL gets
  // both hosts at once: the free/pro split follows the key, and prompting again
  // after a plan change would read as a bug.
  // Which of a provider's platforms this reader is on. Unknown or unset means
  // the first, which is what everyone had before there was a choice, so an
  // existing setup keeps working without being asked anything.
  function siteFor(provider, host) {
    const list = provider && provider.sites;
    if (!list || !list.length) return null;
    return list.find((x) => x.host === host) || list[0];
  }

  // Ask for the host actually about to be used, not both of a provider's two.
  // Chrome's prompt names the domain, and naming one the reader has not chosen
  // is asking for access to somewhere we will never go.
  function originsFor(provider, customOrigin, siteHost) {
    if (!provider) return [];
    if (provider.custom) return customOrigin ? [customOrigin + "/*"] : [];
    const site = siteFor(provider, siteHost);
    if (site) return [site.origin + "/*"];
    return [provider.origin + "/*"].concat((provider.altOrigins || []).map((o) => o + "/*"));
  }

  // https only (with one carved-out exception) no credentials in the URL,
  // no trailing slash. Returns { baseUrl, origin } or null: the single gate
  // for user-supplied endpoints.
  //
  // The exception: plain http is allowed for the loopback hosts (localhost /
  // 127.0.0.1 / [::1]) and nothing else. The https rule exists to keep API
  // keys off cleartext networks; loopback traffic never reaches a network, so
  // the rule has nothing to protect there, and refusing it is what kept
  // local model servers (Ollama on 11434, LM Studio on 1234) unusable
  // (issue #4). "localhost." with a trailing dot and lookalike subdomains
  // (localhost.evil.com) resolve elsewhere and stay refused.
  //
  // Accepts EITHER a base URL or a full endpoint. Provider docs hand out the
  // full ".../v1/chat/completions" form as often as the base, and pasting that
  // into a base-URL field would otherwise produce
  // ".../chat/completions/chat/completions" and a 404 the user cannot explain.
  function isLoopbackHost(hostname) {
    const h = String(hostname || "").toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
  }
  function parseCustomBase(input) {
    const raw = String(input || "").trim();
    if (!raw) return null;
    let u;
    try { u = new URL(raw); } catch (_e) { return null; }
    if (u.protocol !== "https:" &&
        !(u.protocol === "http:" && isLoopbackHost(u.hostname))) return null;
    if (u.username || u.password) return null;
    const path = u.pathname
      .replace(/\/+$/, "")
      .replace(/\/chat\/completions$/, "")
      .replace(/\/audio\/speech$/, "")
      .replace(/\/completions$/, "");
    return { baseUrl: u.origin + path, origin: u.origin };
  }

  // Endpoint for a resolved config. DeepL Free keys end in ":fx".
  function endpointFor(provider, cfg) {
    if (!provider) return "";
    if (provider.kind === "deepl") {
      const free = /:fx$/.test(String((cfg && cfg.key) || ""));
      return (free ? "https://api-free.deepl.com" : "https://api.deepl.com") + "/v2";
    }
    const base = (cfg && cfg.baseUrl) || provider.baseUrl || "";
    return base.replace(/\/+$/, "");
  }

  // Model ids worth offering for subtitle translation. Gemini returns them
  // prefixed with "models/", and every provider mixes in things that cannot
  // translate a line of text (embeddings, TTS, image, rerank) or that would be
  // far too slow (reasoning/thinking variants: see the reasoning error code).
  const MODEL_REJECT =
    /embed|rerank|tts|audio|speech|image|vision|ocr|video|guard|moderation|whisper|transcri|diariz|search|live|realtime|codex|thinking|reasoner|-r1\b|dall-e|sora|computer-use|deep-research|turbo-instruct|^(?:davinci|babbage)/i;
  // OpenAI's "-pro" models answer only on the Responses API. Other providers'
  // "pro" models (deepseek-v4-pro) are ordinary chat models.
  const RESPONSES_ONLY = /^(?:o\d+|gpt-[\d.]+(?:-[a-z]+)?)-pro(?:-|$)/i;

  function usableModels(ids) {
    const seen = new Set();
    const out = [];
    for (const raw of ids || []) {
      const id = String(raw || "").replace(/^models\//, "");
      if (!id || MODEL_REJECT.test(id) || RESPONSES_ONLY.test(id) || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out.sort();
  }

  // Error code (from background.js) -> i18n key. Lives here so the popup and
  // the options page cannot drift apart on what a code means.
  // A voice id is not a name. "zh-CN-XiaoxiaoMultilingualNeural" tells a user
  // nothing they can act on, and a dropdown of thirteen of them is a wall.
  // Azure bakes the two facts that matter into the id: who the voice is, and
  // which language it grew up speaking, which is the accent it carries into
  // every other one, so the label is parsed rather than kept in a table that
  // would drift from the list above. Providers whose ids are already words
  // (alloy, Kore) are left alone.
  // A provider locale ("zh-CN", "en-US") onto one of our fifty target-language
  // codes, so the label can borrow the language's own name from languages.js
  // instead of keeping a second list of them here.
  const VOICE_LOCALE_LANG = {
    "zh-CN": "zh-CN", "zh-TW": "zh-TW", "en-US": "en", "en-GB": "en",
    "en-AU": "en", "ja-JP": "ja", "ko-KR": "ko", "de-DE": "de", "fr-FR": "fr",
    "fr-CA": "fr", "es-ES": "es", "es-MX": "es", "it-IT": "it",
    "pt-BR": "pt", "pt-PT": "pt", "ru-RU": "ru", "nl-NL": "nl", "pl-PL": "pl",
    "tr-TR": "tr", "sv-SE": "sv", "th-TH": "th", "vi-VN": "vi", "id-ID": "id",
    "ar-SA": "ar", "hi-IN": "hi", "uk-UA": "uk"
  };

  // Chirp 3 HD ships the same thirty names across every locale it supports, and
  // the gender belongs to the voice, not to the locale. Checked against
  // Google's own voices.list for cmn-CN and en-US (2026-08-22): thirty names in
  // both, zero disagreements, so one table answers for all fifty target
  // languages. Google publishes this; nothing here is invented. It is the one
  // understandable thing about a menu of star names, and the cheapest possible
  // equivalent of what Azure's ids already carry.
  const CHIRP3_GENDER = {
    Achernar: "f", Achird: "m", Algenib: "m", Algieba: "m", Alnilam: "m",
    Aoede: "f", Autonoe: "f", Callirrhoe: "f", Charon: "m", Despina: "f",
    Enceladus: "m", Erinome: "f", Fenrir: "m", Gacrux: "f", Iapetus: "m",
    Kore: "f", Laomedeia: "f", Leda: "f", Orus: "m", Puck: "m",
    Pulcherrima: "f", Rasalgethi: "m", Sadachbia: "m", Sadaltager: "m",
    Schedar: "m", Sulafat: "f", Umbriel: "m", Vindemiatrix: "f",
    Zephyr: "f", Zubenelgenubi: "m"
  };

  // Which engine generation a fetched Google id belongs to. The id carries it,
  // so the menu can group by it instead of listing four families as one wall.
  // The provider is optional and only matters for the one case where the id
  // carries no tier but the voice still belongs to one: a Google family short
  // name ("Achernar") IS a Chirp 3 HD voice: the worker builds the full id
  // from it. Without this the collapsed names from mergeFetched land in the
  // untiered bucket and Google's best tier is the one group with no heading.
  function ttsVoiceTier(voiceId, p) {
    const m = /^[a-z]{2,3}-[A-Z]{2}-(Chirp3-HD|Neural2|Wavenet|Standard|Studio|Polyglot)-/
      .exec(String(voiceId || ""));
    if (m) return m[1];
    if (p && p.kind === "google-tts" && (p.voices || []).indexOf(voiceId) >= 0) return "Chirp3-HD";
    return "";
  }

  // A fetched id and a built-in short name are often the SAME voice under two
  // spellings: Google answers "cmn-CN-Chirp3-HD-Achernar" for the "Achernar"
  // already in the family list, and an exact-string merge kept both. Measured
  // against the live list on 2026-08-22: of the 38 voices cmn-CN returns, 30
  // were that, so the button's real yield is eight and the menu it produced was
  // 44% echo. Keeping the SHORT name is the deliberate half of this: the short
  // one follows the reader across all fifty languages, the full one is pinned
  // to the language it was fetched for.
  //
  // What the first version got wrong: it DROPPED the echo, and the language
  // catalogue then showed only what was left. Those thirty were not noise:
  // they are Chirp 3 HD, the best tier Google sells and the one the default
  // (Kore) lives in, and the fetch answering with them is positive proof they
  // work in this language. So pressing "fetch" made the thirty best voices,
  // and the default among them, vanish from the menu until you pressed the way
  // back. Reported on a real machine as "拉取音色后变成这样了".
  // So: the echo is COLLAPSED onto the short name, not dropped. Same one-entry-
  // per-voice result, same short spelling that follows the reader, but the
  // voice stays on the menu. Confirmed names come first: they are the better
  // tier, and the family default is among them.
  function ttsMergeFetched(p, fetched) {
    const family = (p && p.voices) || [];
    const seen = new Set();
    const confirmed = [];
    const fresh = [];
    for (const id of fetched || []) {
      if (!id) continue;
      const echoOf = family.find((b) => id === b || id.slice(-(b.length + 1)) === "-" + b);
      const keep = echoOf || id;
      if (seen.has(keep)) continue;
      seen.add(keep);
      (echoOf ? confirmed : fresh).push(keep);
    }
    return confirmed.concat(fresh);
  }

  // Turn an id into something a person can choose between. Three shapes reach
  // here and each carries a different useful fact:
  //   Azure: who the voice is, and the accent its home locale gives it
  //   Chirp 3: a star name, which says nothing, plus a published gender
  //   Google full: the engine generation, which is the real difference between
  //                 cmn-CN-Wavenet-A and cmn-CN-Standard-A
  // Anything else is returned untouched rather than mangled into a guess.
  // The nine ElevenLabs ids this extension ships are that service's own
  // long-standing defaults, and every one of them has a name people know it
  // by. Without this the menu is nine twenty-character tokens: measured on a
  // real machine and reported as "the voices are all garbled", which is
  // exactly what an opaque id looks like when the row beside it says Achernar.
  const ELEVEN_NAMES = {
    "21m00Tcm4TlvDq8ikWAM": ["Rachel", "f"],
    // Fish Audio's two documented example voices.
    "ca3007f96ae7499ab87d27ea3599956a": ["E-Girl", "f"],
    "9a9cf47702da476aa4629e2506d4a857": ["Energetic Male", "m"],
    "AZnzlk1XvdvUeBnXmlld": ["Domi", "f"],
    "EXAVITQu4vr4xnSDxMaL": ["Bella", "f"],
    "ErXwobaYiN019PkySvjV": ["Antoni", "m"],
    "MF3mGyEYCl7XYWbV9V6O": ["Elli", "f"],
    "TxGEqnHWrfWFTfGW9XjX": ["Josh", "m"],
    "VR6AewLTigWG4xSOukaG": ["Arnold", "m"],
    "pNInz6obpgDQGcFmaJgB": ["Adam", "m"],
    "yoZ06aMxZJJ28mfd3POQ": ["Sam", "m"]
  };

  // Grok Voice's 28 built-in voice ids are lowercase; show them capitalized.
  const GROK_VOICE_NAMES = {
    eve: "Eve", ara: "Ara", rex: "Rex", sal: "Sal", leo: "Leo",
    altair: "Altair", atlas: "Atlas", aurora: "Aurora", carina: "Carina",
    castor: "Castor", celeste: "Celeste", cosmo: "Cosmo", helios: "Helios",
    helix: "Helix", iris: "Iris", kepler: "Kepler", liora: "Liora",
    lumen: "Lumen", luna: "Luna", lux: "Lux", naksh: "Naksh",
    orion: "Orion", perseus: "Perseus", rigel: "Rigel", sirius: "Sirius",
    ursa: "Ursa", zagan: "Zagan", zenith: "Zenith"
  };

  function ttsVoiceLabel(voiceId, langNativeName, genderWord) {
    const id = String(voiceId || "");
    if (GROK_VOICE_NAMES[id]) return GROK_VOICE_NAMES[id];
    const mai = /^(Harper|Grant):MAI-Voice-(2\.1)(-Flash)?$/.exec(id);
    if (mai) {
      const g = genderWord ? genderWord(mai[1] === "Harper" ? "f" : "m") : "";
      return mai[1] + " · MAI-Voice " + mai[2] + (mai[3] ? " Flash" : "") + (g ? " · " + g : "");
    }
    const el = ELEVEN_NAMES[id];
    if (el) {
      const g = genderWord ? genderWord(el[1]) : "";
      return g ? el[0] + " · " + g : el[0];
    }
    // Azure numbers its revisions inside the name (Xiaoxiao2, JennyV2) so the
    // name part has to admit digits here exactly as the shape check does, or a
    // voice that is accepted for speaking is still shown as a raw id.
    // Match the whole middle rather than trying to spell Azure's taxonomy in
    // one pattern: it stacks decorations (Multilingual, Turbo, Dialects) and
    // then numbers the revision after them: JennyMultilingualV2Neural. A
    // pattern that guesses the order drops the names it does not predict back
    // to a raw id, which is the failure this is here to prevent.
    const az = /^([a-z]{2,3})-([A-Z]{2})-(.+)Neural$/.exec(id);
    if (az) {
      const person = az[3].replace(/(?:Multilingual|Turbo|Dialects)(?:V\d+)?$/, "") || az[3];
      const code = VOICE_LOCALE_LANG[az[1] + "-" + az[2]];
      const home = code && langNativeName ? langNativeName(code) : "";
      return home ? person + " · " + home : person;
    }
    const tier = ttsVoiceTier(id);
    if (tier) {
      const rest = id.slice(id.indexOf(tier) + tier.length + 1);
      // A Chirp 3 full id is the same voice as the short name we already ship;
      // label it the same way so the two spellings never read as two voices.
      if (tier === "Chirp3-HD") return ttsVoiceLabel(rest, langNativeName, genderWord);
      return tier + " · " + rest;
    }
    const g = CHIRP3_GENDER[id];
    if (g) {
      const word = genderWord ? genderWord(g) : "";
      return word ? id + " · " + word : id;
    }
    return id;
  }

  // The machine's own voices, narrowed to the language being read. Chrome
  // fills this table asynchronously and the first synchronous call is empty,
  // so every caller also has to repaint on "voiceschanged": this decides only
  // WHICH of the arrived voices belong to the language. Both surfaces read it
  // from here rather than each keeping its own copy: the popup and the
  // settings page disagreeing about what is on offer is how the picker starts
  // naming a voice that is not the one speaking. Falling back to the whole set
  // when nothing matches beats an empty menu: some systems tag a voice with
  // the base language only.
  // Apple ships two packs of machine voices with every Mac: Eloquence (the
  // eight names below, each cloned per language) and the Effects novelties.
  // Measured on a real profile: 111 of 199 voices were these. They are
  // accessibility voices, not junk, so they stay choosable, but at the
  // BOTTOM, under their own heading (the maintainer's call, 2026-08-24),
  // burying the usable ones. Matched by the base name before the bracket;
  // macOS localises voice names on non-English systems, in which case the
  // match simply misses and the voice stays in the main list: degraded, not
  // wrong. Windows has neither pack, so the group never appears there.
  const MAC_MACHINE_VOICES = new Set([
    // Eloquence
    "Eddy", "Flo", "Grandma", "Grandpa", "Reed", "Rocko", "Sandy", "Shelley",
    // Effects
    "Albert", "Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos",
    "Good News", "Jester", "Organ", "Superstar", "Trinoids", "Whisper",
    "Wobble", "Zarvox"
  ]);
  function ttsLocalVoiceIsMachine(name) {
    const base = String(name || "").split(" (")[0];
    return MAC_MACHINE_VOICES.has(base);
  }

  // The one list both surfaces render, split so both can head the machine
  // voices the same way. localVoiceNames stays the flat answer: ordinary
  // voices first, machine voices last, so every existing caller gets the
  // ordering for free.
  // Language tags for the SAME language, as the various speech engines spell
  // them. A bare prefix comparison is not enough: Chrome and macOS label
  // Mandarin voices cmn-Hans-CN as often as zh-CN, and a reader whose target
  // is zh then matched nothing, which fell through to "show everything" and
  // put all hundred-and-ninety-odd voices of every language in the menu. That
  // is the list a real profile produced. The other groups here are the same story in
  // languages we also translate into.
  const TTS_LANG_KIN = [
    ["zh", "cmn", "yue", "wuu", "hak", "nan"],
    ["no", "nb", "nn"],
    ["he", "iw"],
    ["id", "in"],
    ["fil", "tl"],
    ["pt", "pt"],
    ["sr", "sh", "hr", "bs"]
  ];

  function ttsLangKin(base) {
    for (const row of TTS_LANG_KIN) if (row.includes(base)) return row;
    return [base];
  }

  function ttsLocalVoiceSplit(synth, lang) {
    if (!synth) return { normal: [], machine: [] };
    let all = [];
    try { all = synth.getVoices() || []; } catch (_e) { return { normal: [], machine: [] }; }
    const base = String(lang || "").split("-")[0].toLowerCase();
    const kin = ttsLangKin(base);
    const hit = all.filter(
      (v) => kin.includes(String(v.lang || "").toLowerCase().split("-")[0]));
    const names = (hit.length ? hit : all).map((v) => v.name);
    return {
      normal: names.filter((n) => !ttsLocalVoiceIsMachine(n)),
      machine: names.filter(ttsLocalVoiceIsMachine),
      // Whether this list is actually THIS language's. The fallback above
      // hands back every voice on the machine when nothing matched, which is
      // the difference between "here are your Swahili voices" and "here is
      // everything, and none of it reads Swahili": a caller that cannot tell
      // the two apart offers an English voice for a Swahili line and says
      // nothing. Measured 2026-09-03: a Mac with 180 voices, 0 for sw, read
      // the Swahili translation aloud in Samantha, with neither surface
      // mentioning it.
      matched: hit.length > 0
    };
  }

  function ttsLocalVoiceNames(synth, lang) {
    const s = ttsLocalVoiceSplit(synth, lang);
    return s.normal.concat(s.machine);
  }

  // A fetched voice is not in the built-in table, so it is recognised by shape:
  // Azure ships "<lang>-<REGION>-<Name>Neural", Google full names that already
  // carry their locale and family. Anything else is not this provider's and is
  // refused rather than spliced into a request that cannot work.
  function ttsVoiceShapeOk(p, voice) {
    // The name part carries digits in Azure's own catalogue: Xiaoxiao2Neural,
    // JennyMultilingualV2Neural are how it numbers revisions. Spelling it
    // [A-Za-z]+ refused every one of them, so a voice the settings page had
    // just fetched and offered was replaced by the default without a word.
    // Still alphanumeric and still anchored to the -Neural suffix, so nothing
    // that could rewrite a request gets through.
    // DragonHD voices carry a colon: en-US-Ava:DragonHDLatestNeural.
    if (p.kind === "azure-speech") return /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9]+(?::[A-Za-z0-9]+)?Neural$/.test(voice);
    if (p.kind === "google-tts") {
      // The family segment is not enumerated. Google has shipped Journey, News,
      // Casual and Chirp-HD since this line was written, and a list of family
      // names refuses a voice the user has just FETCHED FROM GOOGLE: the one
      // kind of name that is certainly real, so the family default spoke
      // instead. Unlike Azure and ElevenLabs, this value goes into a JSON field
      // rather than a URL, so what has to be excluded is a separator, not an
      // unfamiliar word: locale prefix, then hyphen-joined alphanumerics only.
      return /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9]+(-[A-Za-z0-9]+)+$/.test(voice);
    }
    // ElevenLabs ids are opaque 20-character tokens; anything else did not come
    // from its list and must not be pasted into a URL path.
    if (p.kind === "elevenlabs") return /^[A-Za-z0-9]{16,32}$/.test(voice);
    // These three carry the voice in a JSON field, never a URL.
    if (p.kind === "fish-audio") return /^[a-f0-9]{24,40}$/.test(voice);
    if (p.kind === "speechify" || p.kind === "soniox" || p.kind === "grok-tts") return /^[A-Za-z0-9_\-]{2,64}$/.test(voice);
    return false;
  }

  // "Does this voice belong to this provider": the one question the engine and
  // both pickers have to answer the same way. They did not: the worker counted
  // the built-in family PLUS anything shaped like this provider's (which is
  // what fetching a language's voices hands back), while the popup counted the
  // family alone. So a fetched voice was drawn as the family default and the
  // menu named Kore while the engine spoke cmn-CN-Neural2-C. Same disease as
  // the usability predicate that had to be pulled together in 1bf5ee4.
  function ttsVoiceOwned(p, voice) {
    if (!p || !voice) return false;
    // The local engine's voices are whatever this machine has; the page that
    // enumerated them is the only authority, so nothing here can vet them.
    if (p.localVoices) return true;
    // A custom server's voices are whatever it serves; the user's typed name
    // is the only authority there: same reasoning as the local engine above.
    // A NAME, though: the preview path hands this whatever the message
    // carried, and "anything truthy" would bless an object as a voice.
    if (p.custom) return typeof voice === "string";
    if ((p.voices || []).includes(voice)) return true;
    return !!p.listVoices && ttsVoiceShapeOk(p, voice);
  }

  // Which locale each provider speaks a target language in. These live here
  // rather than in the worker because both pickers need the same answer: a
  // voice fetched for one language must not be NAMED by a menu when the
  // engine will not use it for the language being read now.
  // Chirp 3 HD locales, per Google's published list (untested against a live
  // key: the machine-check clause of the read-aloud test drive covers this).
  // A target language that is not in the family is an honest unsupportedTarget,
  // never an English voice mangling someone else's language.
  const GOOGLE_TTS_LANG = {
    "en": "en-US", "de": "de-DE", "es": "es-ES", "fr": "fr-FR", "it": "it-IT",
    "ja": "ja-JP", "ko": "ko-KR", "nl": "nl-NL", "pl": "pl-PL", "pt": "pt-BR",
    "ru": "ru-RU", "th": "th-TH", "tr": "tr-TR", "vi": "vi-VN", "id": "id-ID",
    "hi": "hi-IN", "ar": "ar-XA", "uk": "uk-UA", "sw": "sw-KE", "bn": "bn-IN",
    "mr": "mr-IN", "ta": "ta-IN", "te": "te-IN", "ur": "ur-IN",
    // Chirp 3 grew from 29 locales to 57 between the 2026-01 snapshot this table
    // was written from and 2026-08. Everything below was being told "this
    // provider does not support your language" while Google supported it all
    // along: a wrong answer, not a missing feature.
    "sv": "sv-SE", "da": "da-DK", "no": "nb-NO", "fi": "fi-FI", "cs": "cs-CZ",
    "el": "el-GR", "hu": "hu-HU", "ro": "ro-RO", "bg": "bg-BG", "sk": "sk-SK",
    "sl": "sl-SI", "hr": "hr-HR", "sr": "sr-RS", "lt": "lt-LT", "lv": "lv-LV",
    "et": "et-EE", "iw": "he-IL",
    // Traditional Chinese has no Chirp 3 locale of its own; mainland Mandarin is
    // the closest voice Google offers, and saying nothing at all would be worse.
    "zh-CN": "cmn-CN", "zh-TW": "cmn-CN",
    // Checked against Google's Chirp 3 HD page on 2026-12-11 (53 locales).
    "gu": "gu-IN", "kn": "kn-IN", "ml": "ml-IN", "pa": "pa-IN", "yue": "yue-HK"
    // Still genuinely absent from Chirp 3, and correctly reported as such:
    // fa, ms, fil, af, ca, eu, is and the other Subtwin 1.1 languages.
  };

  // Our fifty target codes onto the Azure locale whose voices speak them. Only
  // needed to narrow the "list every voice" response: synthesis itself needs no
  // locale, because the multilingual family follows the text.
  // The language a line is read in can come as any tag (a word line's
  // "en-US", "ja-JP", "zh-Hans", "he", "nb", "yue-HK"), while the tables here
  // and in background.js are keyed by the extension's own language codes
  // ("en", "ja", "zh-CN", "zh-TW", "iw", "no", "fil"). This maps one onto the
  // other; an exact lookup missed every regional or alias tag and answered
  // "unsupported language" for a language that was supported.
  function ttsLangKey(code) {
    const l = String(code || "").trim().replace(/_/g, "-").toLowerCase();
    if (!l) return "";
    if (/^(?:zh|cmn)(?:-|$)/.test(l)) return /hant|-tw|-hk|-mo/.test(l) ? "zh-TW" : "zh-CN";
    const base = l.split("-")[0];
    const alias = { he: "iw", nb: "no", nn: "no", tl: "fil", in: "id", ji: "yi" };
    return alias[base] || base;
  }
  const AZURE_TTS_LOCALE = {
    "zh-CN": "zh-CN", "zh-TW": "zh-TW", "en": "en-US", "ja": "ja-JP",
    "ko": "ko-KR", "es": "es-ES", "fr": "fr-FR", "de": "de-DE", "ru": "ru-RU",
    "pt": "pt-BR", "it": "it-IT", "ar": "ar-SA", "hi": "hi-IN", "id": "id-ID",
    "th": "th-TH", "vi": "vi-VN", "nl": "nl-NL", "pl": "pl-PL", "tr": "tr-TR",
    "uk": "uk-UA", "sv": "sv-SE", "da": "da-DK", "no": "nb-NO", "fi": "fi-FI",
    "cs": "cs-CZ", "el": "el-GR", "hu": "hu-HU", "ro": "ro-RO", "bg": "bg-BG",
    "sk": "sk-SK", "sl": "sl-SI", "hr": "hr-HR", "sr": "sr-RS", "lt": "lt-LT",
    "lv": "lv-LV", "et": "et-EE", "iw": "he-IL", "fa": "fa-IR", "bn": "bn-IN",
    "ta": "ta-IN", "te": "te-IN", "mr": "mr-IN", "ur": "ur-PK", "ms": "ms-MY",
    "fil": "fil-PH", "sw": "sw-KE", "af": "af-ZA", "ca": "ca-ES", "eu": "eu-ES",
    "is": "is-IS",
    // Subtwin 1.1 languages that Azure has neural voices for (checked against
    // the Speech service language list on 2026-12-11). Cantonese voices live
    // under zh-HK. No Azure voice yet: ti, yi, ckb, ku, ug, sd, bo, ky, tg,
    // be, la, ha, yo.
    "am": "am-ET", "mt": "mt-MT", "ps": "ps-AF", "ka": "ka-GE", "hy": "hy-AM",
    "ne": "ne-NP", "pa": "pa-IN", "gu": "gu-IN", "kn": "kn-IN", "ml": "ml-IN",
    "or": "or-IN", "si": "si-LK", "km": "km-KH", "lo": "lo-LA", "my": "my-MM",
    "mn": "mn-MN", "kk": "kk-KZ", "uz": "uz-UZ", "az": "az-AZ", "mk": "mk-MK",
    "yue": "zh-HK", "so": "so-SO", "zu": "zu-ZA"
  };

  // MAI-Voice 2.1 (Azure, public preview): the locales that have both Harper
  // and Grant, per learn.microsoft.com/azure/ai-services/speech-service/mai-voices
  // (checked 2026-12-11). Spain has no Harper/Grant, so Spanish uses es-MX.
  // Not listed (Greek, Japanese, Arabic, Hebrew and the rest): the Multilingual
  // default speaks instead.
  const MAI_LOCALE = {
    "zh-CN": "zh-CN", "zh-TW": "zh-CN", "en": "en-US", "es": "es-MX", "fr": "fr-FR",
    "de": "de-DE", "ru": "ru-RU", "pt": "pt-BR", "it": "it-IT", "hi": "hi-IN",
    "id": "id-ID", "th": "th-TH", "vi": "vi-VN", "nl": "nl-NL", "pl": "pl-PL",
    "tr": "tr-TR", "sv": "sv-SE", "da": "da-DK", "no": "nb-NO", "fi": "fi-FI",
    "cs": "cs-CZ", "hu": "hu-HU", "ro": "ro-RO", "ko": "ko-KR"
  };
  const MAI_RE = /^(Harper|Grant):(MAI-Voice-2\.1(?:-Flash)?)$/;
  // "Harper:MAI-Voice-2.1-Flash" + "ru" -> { name: "ru-RU-Harper:MAI-Voice-2.1-Flash",
  // locale: "ru-RU" }; null when it is not a MAI voice, { name: "" } when the
  // language has no MAI voice.
  function maiVoiceFor(voice, targetLang) {
    const m = MAI_RE.exec(String(voice || ""));
    if (!m) return null;
    const tl = String(targetLang || "");
    // zh, zh-Hans and nb-NO through the same key table every voice lookup uses.
    const loc = MAI_LOCALE[tl] || MAI_LOCALE[ttsLangKey(tl)] || MAI_LOCALE[tl.split(/[-_]/)[0]] || "";
    return loc ? { name: loc + "-" + m[1] + ":" + m[2], locale: loc } : { name: "", locale: "" };
  }

  // Grok Voice TTS officially supports 20 BCP-47 language codes (plus "auto").
  // Subtwin target codes outside this list map to "" so the UI can warn the
  // user and background.js can send "auto" instead of triggering an HTTP 400.
  const GROK_TTS_EXACT = {
    "ar-eg": "ar-EG", "ar-sa": "ar-SA", "ar-ae": "ar-AE",
    "pt-br": "pt-BR", "pt-pt": "pt-PT",
    "es-mx": "es-MX", "es-es": "es-ES"
  };
  const GROK_TTS_LANG = {
    "en": "en", "ar": "ar-SA", "bn": "bn", "zh-CN": "zh", "zh-TW": "zh",
    "fr": "fr", "de": "de", "hi": "hi", "id": "id", "it": "it",
    "ja": "ja", "ko": "ko", "pt": "pt-BR", "ru": "ru", "es": "es-ES",
    "tr": "tr", "vi": "vi"
  };
  function grokLangFor(code) {
    const raw = String(code || "").trim().replace(/_/g, "-").toLowerCase();
    if (!raw) return "";
    if (GROK_TTS_EXACT[raw]) return GROK_TTS_EXACT[raw];
    return GROK_TTS_LANG[ttsLangKey(raw)] || "";
  }

  // Does this voice apply to the language being read RIGHT NOW? A short family
  // name always does: that is what "follows the reader" means. A fetched name
  // carries the locale it was fetched for, and outside that locale the engine
  // falls back to the family default. A menu that keeps naming it there is the
  // same lie as naming a voice from another provider.
  function ttsVoiceAppliesTo(p, voice, targetLang) {
    if (!p || !voice) return false;
    // The family this extension SHIPS is cross-language by construction: that
    // is the whole reason those twelve Azure entries are the Multilingual ones.
    // Their ids carry a locale because that is where the accent comes from, not
    // where the voice may be used, and reading the prefix as a restriction
    // threw the family out: measured 10 of 12 refused while reading Chinese and
    // 12 of 12 reading Taiwanese Chinese, the default among them. Only a voice
    // from OUTSIDE this list: one the user fetched for a particular language:
    // is pinned to it.
    if ((p.voices || []).indexOf(voice) >= 0) return true;
    const carried = /^([a-z]{2,3}-[A-Z]{2})-/.exec(voice);
    if (!carried) return true;
    const want = p.kind === "google-tts" ? GOOGLE_TTS_LANG[ttsLangKey(targetLang)]
      : p.kind === "azure-speech" ? AZURE_TTS_LOCALE[ttsLangKey(targetLang)] : "";
    return !want || carried[1] === want;
  }

  const ERROR_KEYS = {
    noProvider: "byoErrNoProvider",
    noKey: "byoErrNoKey",
    noModel: "byoErrNoModel",
    noModelEmpty: "byoErrNoModelEmpty",
    notApi: "byoErrNotApi",
    badBaseUrl: "byoErrBadBaseUrl",
    // A key pasted into the address itself: the address is synced, the key
    // field is not, so this is the one way a key could leave the machine.
    urlHasKey: "byoErrUrlHasKey",
    noPerm: "byoErrNoPerm",
    auth: "byoErrAuth",
    forbidden: "byoErrForbidden",
    limited: "byoErrLimited",
    quota: "byoErrQuota",
    badRequest: "byoErrBadRequest",
    // A model from the list that is not a chat model (transcription, speech,
    // completions-only): the address and the key are fine.
    notChat: "byoErrNotChat",
    badShape: "byoErrBadShape",
    reasoning: "byoErrReasoning",
    netfail: "byoErrNetfail",
    unsupportedTarget: "byoErrUnsupportedTarget",
    noRegion: "ttsErrNoRegion",
    // Read-aloud's own "the provider said no": byoErrBadRequest names a model
    // name and a base URL, and the read-aloud card has neither field.
    refused: "ttsErrRefused",
    // This computer has no voices at all: not a connection problem.
    noSynth: "ttsNoSynth",
    // …and its own "nothing came back to play": badShape asks for a
    // non-thinking model, which is a sentence about translation.
    noAudio: "ttsErrNoAudio"
  };

  // "Cannot reach it" means something else for an endpoint the reader typed in
  // themselves. A public API that will not answer is a network or a regional
  // problem; a server of their own is usually either not running or not yet
  // allowing the extension to call it, and a browser cannot tell those two
  // apart, because a CORS refusal reaches script as an ordinary network error.
  // So that message names both, and names the setting that fixes the second.
  // A 403 from a server on this machine is not an account problem: Ollama and
  // LM Studio refuse a browser origin they were never told to allow, and say
  // it with 403. Telling that reader to check a balance, or a key they never
  // typed (these presets are keyless), sends them somewhere that does not
  // exist.
  // "Set OLLAMA_ORIGINS, or flip the CORS switch in LM Studio" is the right
  // advice for a server on this machine and misleading for anything else: a
  // custom endpoint pointed at a public https host that fails to resolve got
  // told to go and configure Ollama. So the local wording follows the ADDRESS,
  // not merely the fact that the reader typed one.
  function isLoopback(origin) {
    // Through URL: splitting on ":" cut "[::1]:11434" down to "[" and the
    // IPv6 loopback never counted as local.
    const raw = String(origin || "").trim();
    let h = "";
    try { h = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : "http://" + raw).hostname; }
    catch (_e) { h = raw.split(/[/]/)[0]; }
    h = h.toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
  }

  // Does a typed address carry a credential in its query string? Addresses
  // (custom endpoints, both translation and read-aloud) live in
  // chrome.storage.sync; keys live in local. A key smuggled into the address
  // would ride sync to the browser account: the one thing the privacy page
  // promises never happens, so the address is refused before it is saved.
  const SECRET_PARAM = /[?&#](api[_-]?key|apikey|key|token|access[_-]?token|secret|password|passwd|sig|signature|credential)=/i;
  function urlCarriesSecret(raw) {
    return SECRET_PARAM.test(String(raw || ""));
  }

  function errorKey(code, provider, origin) {
    const own = provider && (provider.localServer ||
      (provider.custom && (origin === undefined || isLoopback(origin))));
    if (code === "netfail" && own) return "byoErrNetfailLocal";
    if (code === "forbidden" && own) return "byoErrForbiddenLocal";
    return ERROR_KEYS[code] || "byoErrFailed";
  }

  // ---- read-aloud (TTS) providers ----------------------------------------
  // A separate registry: synthesis is not translation, and the two feed
  // different pickers with different lifecycles. The voices listed for Azure
  // and Google are their MULTILINGUAL families on purpose: the text being
  // spoken is the translation, which can be any of the 50 target languages,
  // so a voice pinned to one language would be wrong the moment the user
  // switches targets. Their two hosts ship in optional_host_permissions
  // together with the PRIVACY paragraph and the store justification (§7.5C:
  // the same change or nothing).
  const TTS_PROVIDERS = [
    {
      // Gemini's own speech models: the same Gemini API key as translation,
      // a free tier, and one voice that speaks every language it reads
      // (the language is detected from the text). Interactions API; the worker
      // also understands the older generateContent answer (raw 24 kHz PCM).
      id: "gemini-tts", name: "Gemini TTS", short: "Gemini", kind: "gemini-tts",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      origin: "https://generativelanguage.googleapis.com",
      // Flash-Lite TTS: the cheapest, free tier, 100+ languages (2026-12).
      defaultModel: "gemini-3.8-flash-lite-tts",
      models: ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts", "gemini-2.5-flash-preview-tts"],
      voices: [
        "Kore", "Puck", "Zephyr", "Charon", "Aoede", "Leda", "Orus", "Fenrir",
        "Callirrhoe", "Autonoe", "Enceladus", "Iapetus", "Umbriel", "Algieba",
        "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar",
        "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird",
        "Zubenelgenubi", "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat"
      ],
      defaultVoice: "Kore",
      keyHint: "AIza…",
      keyUrl: "https://aistudio.google.com/apikey",
      pricingUrl: "https://ai.google.dev/gemini-api/docs/pricing",
      tint: "#4285F4", initials: "G"
    },
    {
      id: "openai-tts", name: "OpenAI TTS", short: "OpenAI", kind: "openai-speech",
      listModels: true,
      baseUrl: "https://api.openai.com/v1",
      origin: "https://api.openai.com",
      defaultModel: "gpt-4o-mini-tts",
      // The documented speech models. gpt-4o-mini-tts is the default (the
      // newer voices need it); tts-1/-hd stay for anyone matching older docs.
      models: ["gpt-4o-mini-tts", "tts-1", "tts-1-hd"],
      // The speech voices are a fixed, documented set: no list endpoint to ask.
      // The documented set, all of them cross-language. ballad/verse/marin/cedar
      // arrived after the first cut and need gpt-4o-mini-tts, which is the
      // default model above.
      voices: ["alloy", "ash", "ballad", "cedar", "coral", "echo", "fable",
               "marin", "nova", "onyx", "sage", "shimmer", "verse"],
      defaultVoice: "alloy",
      keyHint: "sk-…",
      keyUrl: "https://platform.openai.com/api-keys",
      pricingUrl: "https://openai.com/api/pricing/",
      tint: "#10A37F", initials: "AI"
    },
    {
      // Grok Voice (xAI / SpaceXSI Text to Speech REST API): 28 built-in
      // multilingual voices plus optional custom voices, raw MP3 output.
      // Officially supports 20 BCP-47 languages; other languages fall back
      // to "auto" (auto-detect) with varying pronunciation accuracy.
      id: "grok-tts", name: "Grok Voice", short: "Grok", kind: "grok-tts",
      baseUrl: "https://api.grok.com",
      origin: "https://api.grok.com",
      defaultModel: "",
      models: [],
      voices: [
        "eve", "ara", "rex", "sal", "leo",
        "altair", "atlas", "aurora", "carina", "castor", "celeste", "cosmo",
        "helios", "helix", "iris", "kepler", "liora", "lumen", "luna", "lux",
        "naksh", "orion", "perseus", "rigel", "sirius", "ursa", "zagan", "zenith"
      ],
      defaultVoice: "eve",
      listVoices: true,
      keyHint: "xai-…",
      keyUrl: "https://console.x.ai/",
      pricingUrl: "https://docs.grok.com/developers/models/text-to-speech",
      tint: "#5A5A5A", initials: "X"
    },
    {
      id: "google-tts", name: "Google Cloud TTS", short: "Google", kind: "google-tts",
      baseUrl: "https://texttospeech.googleapis.com",
      origin: "https://texttospeech.googleapis.com",
      defaultModel: "",
      // Chirp 3 HD short names; the worker builds "<locale>-Chirp3-HD-<name>"
      // from the CURRENT target language (see GOOGLE_TTS_LANG in background.js),
      // so one picked voice follows the user across languages.
      // The full documented Chirp 3 set. Eight was a cut made when there was
      // no way to hear one before choosing it; Preview makes the rest useful
      // rather than a wall of names.
      voices: [
        "Achernar", "Achird", "Algenib", "Algieba", "Alnilam", "Aoede",
        "Autonoe", "Callirrhoe", "Charon", "Despina", "Enceladus", "Erinome",
        "Fenrir", "Gacrux", "Iapetus", "Kore", "Laomedeia", "Leda", "Orus",
        "Pulcherrima", "Puck", "Rasalgethi", "Sadachbia", "Sadaltager",
        "Schedar", "Sulafat", "Umbriel", "Vindemiatrix", "Zephyr",
        "Zubenelgenubi"
      ],
      defaultVoice: "Kore",
      // Google can be asked for the voices of ONE language; the built-in list
      // above stays as the offline answer and as the cross-language family.
      listVoices: true,
      keyHint: "AIza…",
      keyUrl: "https://console.cloud.google.com/apis/credentials",
      pricingUrl: "https://cloud.google.com/text-to-speech/pricing",
      tint: "#1967D2", initials: "G"
    },
    {
      // The only one that asks for nothing. Chrome already ships voices; this
      // is the entry that lets someone hear the feature at all before deciding
      // whether it is worth an API key, and the answer to "read-aloud needs a
      // paid account" being the first thing a new user meets. Quality is
      // whatever the operating system has. It asks for no key and no host of
      // OURS, which is not the same as "nothing leaves the machine", and the
      // shorter claim that used to stand here was false: Chrome's own online
      // voices (localService === false; the ones named "Google …") hand the
      // line to their maker to be synthesized. resolveTts and PRIVACY.md say
      // so; this comment was the source of a settings-page sentence that went
      // on promising the opposite in twenty languages.
      id: "local-speech", name: "浏览器内置（免费）", nameKey: "provLocalSpeech",
      // shortKey too: the bare short leaked Chinese into nineteen
      // locales' popup voice row (spotted in the de cuthint shot, 2026-09-01).
      short: "浏览器", shortKey: "provLocalSpeechShort", kind: "local-speech",
      baseUrl: "", origin: "",
      keyless: true,
      // The machine decides. The settings page fills this from
      // speechSynthesis.getVoices() for the language being read.
      voices: [], defaultVoice: "",
      localVoices: true,
      keyHint: "",
      tint: "#5f6368", initials: "◎"
    },
    {
      // The one provider whose key many users already have: 百炼 is a
      // translation provider here too, and its host is already declared. Its
      // reason to exist next to the others is what none of them offer:
      // Chinese regional voices (Beijing, Shanghai, Sichuan, Cantonese…):
      // and Mandarin that Chinese listeners rate above the global engines.
      id: "qwen-tts", name: "阿里云百炼 Qwen-TTS", nameKey: "provQwenTts",
      short: "Qwen-TTS", kind: "qwen-tts",
      baseUrl: "https://dashscope.aliyuncs.com",
      origin: "https://dashscope.aliyuncs.com",
      // Same two platforms as the translate side's 百炼 entry.
      sites: [
        { host: "dashscope.aliyuncs.com", nameKey: "byoSiteCn", baseUrl: "https://dashscope.aliyuncs.com",
          origin: "https://dashscope.aliyuncs.com" },
        { host: "dashscope-intl.aliyuncs.com", nameKey: "byoSiteGlobal", baseUrl: "https://dashscope-intl.aliyuncs.com",
          origin: "https://dashscope-intl.aliyuncs.com" }
      ],
      altOrigins: ["https://dashscope-intl.aliyuncs.com"],
      defaultModel: "qwen3-tts-flash",
      // The documented sisters on the same endpoint; the console lists more
      // (dated snapshots, realtime) that the picker's free-entry can reach.
      models: ["qwen3-tts-flash", "qwen3-tts-instruct-flash", "qwen-tts"],
      // A spread rather than all forty-eight (a wall of names helps nobody):
      // Mandarin personas of both genders, the international-flavoured ones,
      // and the dialects, which are the reason to pick this provider at all.
      // Widened 12→22 on the maintainer's "阿里这个音色特别好" (2026-08-28);
      // the full documented list stays in the official voice-list page.
      voices: [
        "Cherry", "Serena", "Ethan", "Chelsie", "Momo", "Vivian", "Moon",
        "Kai", "Neil", "Seren", "Nofish",
        "Jennifer", "Ryan", "Katerina",
        "Dylan", "Jada", "Sunny", "Eric", "Rocky", "Kiki", "Li", "Peter"
      ],
      defaultVoice: "Cherry",
      keyHint: "sk-…",
      keyUrl: "https://bailian.console.aliyun.com/?apiKey=1",
      pricingUrl: "https://help.aliyun.com/zh/model-studio/models",
      tint: "#FF6A00", initials: "百"
    },
    {
      // The one to reach for when the language is not Chinese: a voice library
      // an order of magnitude larger than anyone else's, cross-language like
      // OpenAI's, and its own cloned voices if the user has made any. Plain
      // binary mp3, which is the cleanest shape any of these providers has.
      id: "elevenlabs", name: "ElevenLabs", nameKey: "provElevenlabs", short: "ElevenLabs", kind: "elevenlabs",
      listModels: true,
      // This base carries no version, because each endpoint names its own
      // (/v1/text-to-speech, /v2/voices). The model list has to say so too:
      // hanging "/models" off the bare host is a 404, so the "your model has
      // been retired" notice could never fire for this provider.
      modelsPath: "/v1/models",
      // …and its own header. Every other listable speech provider here is
      // OpenAI-compatible and takes a Bearer token; this one refuses that.
      keyHeader: "xi-api-key",
      baseUrl: "https://api.elevenlabs.io",
      origin: "https://api.elevenlabs.io",
      // Multilingual v2 is the default on purpose: v3 speaks more languages
      // but is not the model a new key reaches first, and the store copy must
      // describe what people actually get.
      defaultModel: "eleven_multilingual_v2",
      // The current API model family: v2 is the safe default, the 2.5 pair is
      // cheaper/faster, v3 is the newest and the reason this picker exists.
      models: ["eleven_multilingual_v2", "eleven_turbo_v2_5",
               "eleven_flash_v2_5", "eleven_v3"],
      // Voice ids, not names: ElevenLabs identifies by id and the label comes
      // from the list endpoint. These are the documented stock voices.
      voices: [
        "21m00Tcm4TlvDq8ikWAM", "AZnzlk1XvdvUeBnXmlld", "EXAVITQu4vr4xnSDxMaL",
        "ErXwobaYiN019PkySvjV", "MF3mGyEYCl7XYWbV9V6O", "TxGEqnHWrfWFTfGW9XjX",
        "VR6AewLTigWG4xSOukaG", "pNInz6obpgDQGcFmaJgB", "yoZ06aMxZJJ28mfd3POQ"
      ],
      defaultVoice: "21m00Tcm4TlvDq8ikWAM",
      listVoices: true,
      keyHint: "sk_…",
      keyUrl: "https://elevenlabs.io/app/settings/api-keys",
      pricingUrl: "https://elevenlabs.io/pricing",
      tint: "#000000", initials: "11"
    },
    {
      id: "azure-speech", name: "Azure Speech", short: "Azure", kind: "azure-speech",
      // The real endpoint is region-scoped: https://<region>.tts.speech…;
      // the region comes from settings (needsRegion below), baseUrl is unused.
      baseUrl: "",
      origin: "https://*.tts.speech.microsoft.com",
      // Azure China is a separate cloud (operated by 21Vianet) with its own
      // accounts and its own domain; a key from one cloud is not accepted by
      // the other. Only the host suffix differs: the region the reader types
      // still goes in front of it.
      sites: [
        { host: "tts.speech.microsoft.com", nameKey: "byoSiteGlobal", suffix: "tts.speech.microsoft.com",
          origin: "https://*.tts.speech.microsoft.com" },
        { host: "tts.speech.azure.cn", nameKey: "byoSiteCn", suffix: "tts.speech.azure.cn",
          origin: "https://*.tts.speech.azure.cn" }
      ],
      altOrigins: ["https://*.tts.speech.azure.cn"],
      needsRegion: true,
      defaultModel: "",
      // The Multilingual neural family switches language by itself: the only
      // kind that can follow a translation whose language the user may change.
      // Multilingual voices only: one voice follows the user across all fifty
      // target languages (the strategy decided 2026-08-20). The home locale is
      // still audible in the accent, so the list covers the flavours our users
      // actually read in rather than only American English: Chinese first,
      // since "the Chinese voices are better elsewhere" is what prompted this.
      voices: [
        "zh-CN-XiaoxiaoMultilingualNeural", "zh-CN-YunfanMultilingualNeural",
        "ja-JP-MasaruMultilingualNeural", "ko-KR-HyunsuMultilingualNeural",
        "en-US-AvaMultilingualNeural", "en-US-AndrewMultilingualNeural",
        "en-US-EmmaMultilingualNeural", "en-US-BrianMultilingualNeural",
        "de-DE-SeraphinaMultilingualNeural", "fr-FR-VivienneMultilingualNeural",
        "es-ES-ArabellaMultilingualNeural", "it-IT-IsabellaMultilingualNeural",
        // Microsoft's MAI-Voice models (public preview), through the same key
        // and endpoint. Harper and Grant exist in every MAI locale, so the
        // persona follows the reader: the engine adds the locale (maiVoiceFor).
        "Harper:MAI-Voice-2.1-Flash", "Grant:MAI-Voice-2.1-Flash",
        "Harper:MAI-Voice-2.1", "Grant:MAI-Voice-2.1"
      ],
      defaultVoice: "en-US-AvaMultilingualNeural",
      // Azure lists every voice it has, with no language filter: the worker
      // narrows it to the language being read before anything reaches a menu.
      listVoices: true,
      keyHint: "",
      keyUrl: "https://portal.azure.com/#create/Microsoft.CognitiveServicesSpeechServices",
      pricingUrl: "https://azure.microsoft.com/pricing/details/cognitive-services/speech-services/",
      tint: "#0078D4", initials: "Az"
    },
    {
      // Speechify (added in 1.5). simba-3.5 speaks 48 languages under one
      // voice id; the language rides in the request. Answers base64 JSON.
      id: "speechify", name: "Speechify", short: "Speechify", kind: "speechify",
      baseUrl: "https://api.speechify.ai",
      origin: "https://api.speechify.ai",
      defaultModel: "simba-3.5",
      models: ["simba-3.5", "simba-3.2", "simba-3.0"],
      // The voices Speechify's own quickstart names; "Fetch voices" lists the
      // whole catalogue for the language being read.
      voices: ["geffen_32", "george", "henry", "carly", "sabrina"],
      defaultVoice: "geffen_32",
      listVoices: true,
      keyHint: "",
      keyUrl: "https://platform.speechify.ai/api-keys",
      pricingUrl: "https://speechify.ai/text-to-speech-api",
      tint: "#2F43FA", initials: "Sp"
    },
    {
      // Fish Audio (added in 1.5): a large community voice library. The voice
      // is a library model id (reference_id).
      id: "fish-audio", name: "Fish Audio", short: "Fish Audio", kind: "fish-audio",
      baseUrl: "https://api.fish.audio",
      origin: "https://api.fish.audio",
      defaultModel: "s3-pro",
      models: ["s3-pro", "s2.1-pro", "s2-pro", "s1"],
      // Fish's two documented example voices; "Fetch voices" lists the
      // library's voices for the language being read.
      voices: ["9a9cf47702da476aa4629e2506d4a857", "ca3007f96ae7499ab87d27ea3599956a"],
      defaultVoice: "9a9cf47702da476aa4629e2506d4a857",
      listVoices: true,
      keyHint: "",
      keyUrl: "https://fish.audio/app/api-keys/",
      pricingUrl: "https://fish.audio/plan/",
      tint: "#111827", initials: "Fi"
    },
    {
      // Soniox (added in 1.5): known for speech recognition, now also speech
      // synthesis. Every voice speaks every one of its 60+ languages.
      id: "soniox", name: "Soniox", short: "Soniox", kind: "soniox",
      baseUrl: "https://tts-rt.soniox.com",
      origin: "https://tts-rt.soniox.com",
      altOrigins: ["https://api.soniox.com"],
      defaultModel: "tts-rt-v2",
      models: ["tts-rt-v2"],
      voices: ["Maya", "Daniel", "Noah", "Nina", "Emma", "Jack", "Adrian", "Claire",
               "Grace", "Owen", "Mina", "Kenji", "Rafael", "Mateo", "Lucia", "Sofia",
               "Oliver", "Arthur", "Isla", "Victoria", "Cooper", "Mason", "Ruby",
               "Elise", "Arjun", "Rohan", "Priya", "Meera"],
      defaultVoice: "Maya",
      listVoices: true,
      keyHint: "",
      keyUrl: "https://console.soniox.com",
      pricingUrl: "https://soniox.com/pricing",
      tint: "#0E7C66", initials: "So"
    },
    {
      // The read-aloud twin of the translation pane's "custom": a local TTS
      // server speaking the OpenAI shape (Piper wrappers, Kokoro-FastAPI,
      // openai-edge-tts all ship /v1/audio/speech). Same rules as its sibling:
      // the address is ITS OWN key (ttsBaseUrl: D105 is the scar from two
      // editable endpoints sharing one), an empty key means "send no
      // Authorization header", and the voice is hand-typed because these
      // servers rarely publish a voice list (D109).
      id: "custom-speech", name: "Custom (OpenAI-compatible)", nameKey: "byoCustom",
      // `GET /v1/audio/voices` is what the self-hosted OpenAI-compatible
      // speech servers answer on: AllTalk, Kokoro-FastAPI, openai-edge-tts
      // all serve it. It is not in OpenAI's own spec, so a server that has
      // never heard of it answers 404 and the reader keeps typing the name,
      // exactly as before. This is the one provider we ship no voices for,
      // which makes it the one where guessing a name is hardest.
      listVoices: true,
      listModels: true,
      kind: "openai-speech",
      custom: true,
      short: "Custom", shortKey: "byoCustom",
      baseUrl: "", origin: "",
      // The OpenAI-compat convention: servers that ignore the field accept it,
      // servers that require one (openai-edge-tts) want exactly this.
      defaultModel: "tts-1",
      models: [],
      voices: [], defaultVoice: "",
      keyHint: "",
      keyUrl: "", pricingUrl: "",
      // Same slate as the translation pane's custom tile: they are one idea.
      tint: "#5C6B7A", initials: "…"
    }
  ];
  const TTS_TIERS = {
    free: ["local-speech", "custom-speech"],
    global: ["gemini-tts", "google-tts", "azure-speech", "openai-tts", "grok-tts", "elevenlabs",
             "speechify", "fish-audio", "soniox"],
    china: ["qwen-tts"]
  };
  const TTS_ORDER = [].concat(TTS_TIERS.free, TTS_TIERS.global, TTS_TIERS.china);
  for (const p of TTS_PROVIDERS) {
    p.tier = Object.keys(TTS_TIERS).find((k) => TTS_TIERS[k].includes(p.id)) || "global";
  }
  TTS_PROVIDERS.sort((a, b) => TTS_ORDER.indexOf(a.id) - TTS_ORDER.indexOf(b.id));

  const TTS_BY_ID = Object.create(null);
  for (const p of TTS_PROVIDERS) TTS_BY_ID[p.id] = p;

  // ---- key for a catalogue fetched with the reader's own key ----------------
  // Written by the settings page (the only thing that fetches) and read by the
  // popup, which shows what was fetched but never fetches itself. It lives here
  // because both surfaces must spell the key the SAME way: two spellings of one
  // key are two caches, and the popup would come up empty for a list the
  // settings page can plainly see.
  //
  // Two spellings of one server are likewise one server: a trailing slash and a
  // capitalised host would each get their own entry, and the list would come and
  // go depending on which was stored last.
  function normBase(u) {
    const s = String(u || "").trim();
    if (!s) return "";
    try {
      const url = new URL(s);
      url.hash = ""; url.search = "";
      return (url.protocol + "//" + url.host.toLowerCase() +
        url.pathname.replace(/\/+$/, "")).toLowerCase();
    } catch (_e) {
      return s.replace(/\/+$/, "").toLowerCase();
    }
  }

  // NUL between the parts, not a space: a base URL cannot contain one, so no
  // combination of values can spell the same key as a different combination.
  function catalogKey(kind, providerId, forBase, forKey) {
    return kind + "\u0000" + providerId + "\u0000" +
      normBase(forBase) + "\u0000" + (forKey || "");
  }

  // The half of a restore that decides anything, which stored list belongs to
  // the endpoint and key in force. A wrong answer here is the dangerous kind
  // (one server's models shown for another, or one key's voices for a key that
  // may not use them), so it stays a pure function both surfaces can be tested
  // against directly.
  // ---- which languages a fetched voice list is good for ---------------------
  // Four services answer "which voices do you have" for ONE language: Google
  // and Azure name voices after a locale, Speechify and Fish Audio are asked
  // with a language. Everyone else (Grok, ElevenLabs, Soniox, a server of the
  // reader's own) has one list for all of them. The list used to be filed
  // under the language in force either way, so changing the language pair
  // looked under a new name, found nothing, and the reader had to fetch the
  // very same voices again.
  const VOICES_PER_LANG = ["google-tts", "azure-speech", "speechify", "fish-audio"];
  function voicesPerLanguage(p) {
    return !!p && VOICES_PER_LANG.indexOf(p.kind) >= 0;
  }
  function voiceCatalogKind(p, lang) {
    return "v " + (voicesPerLanguage(p) ? (lang || "") : "*");
  }
  // The stored list for this provider, language, endpoint and key. A list that
  // an older version filed under a language is still good for a provider whose
  // list has no language: take the longest one rather than ask for it again.
  function pickVoices(store, p, lang, tag) {
    if (!store || !p || !tag || !tag.ok) return null;
    const own = store[catalogKey(voiceCatalogKind(p, lang), p.id, tag.forBase, tag.forKey)];
    if (own && own.items && own.items.length) return own;
    if (voicesPerLanguage(p)) return null;
    const tail = catalogKey("", p.id, tag.forBase, tag.forKey);
    let best = null;
    for (const k of Object.keys(store)) {
      if (k.slice(0, 2) !== "v " || k.slice(k.indexOf("\u0000")) !== tail) continue;
      const hit = store[k];
      if (hit && hit.items && hit.items.length &&
          (!best || hit.items.length > best.items.length)) best = hit;
    }
    return best;
  }

  root.YTDS_CATALOG = {
    key: catalogKey,
    normBase,
    voiceKind: voiceCatalogKind,
    pickVoices,
    pick: (store, kind, providerId, tag) => {
      if (!store || !tag || !tag.ok) return null;
      const hit = store[catalogKey(kind, providerId, tag.forBase, tag.forKey)];
      return hit && hit.items && hit.items.length ? hit : null;
    }
  };

  root.YTDS_PROVIDERS = {
    list: PROVIDERS,
    get,
    allOrigins,
    originsFor,
    siteFor,
    parseCustomBase,
    endpointFor,
    usableModels,
    errorKey,
    isLoopback,
    urlCarriesSecret,
    tts: {
      list: TTS_PROVIDERS,
      get: (id) => TTS_BY_ID[id] || null,
      voiceLabel: ttsVoiceLabel,
      localVoiceNames: ttsLocalVoiceNames,
      localVoiceSplit: ttsLocalVoiceSplit,
      voiceShapeOk: ttsVoiceShapeOk,
      voiceOwned: ttsVoiceOwned,
      voiceTier: ttsVoiceTier,
      mergeFetched: ttsMergeFetched,
      voiceAppliesTo: ttsVoiceAppliesTo,
      voicesPerLanguage,
      localeFor: { google: GOOGLE_TTS_LANG, azure: AZURE_TTS_LOCALE, grok: GROK_TTS_LANG },
      langKey: ttsLangKey,
      maiVoiceFor,
      grokLangFor
    }
  };
})(typeof self !== "undefined" ? self : this);
