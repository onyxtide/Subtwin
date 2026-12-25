# Privacy Policy: Subtwin

**Effective date:** 25 December 2026
**Products:** Subtwin browser extension (Chrome / Chromium) and Subtwin for Android (`app.subtwin`)
**Developer:** onyxtide · Source code: https://github.com/onyxtide/Subtwin

Subtwin is based on the MIT-licensed [Dual Subtitles for YouTube](https://github.com/Gythiro/yt-dual-subs) by Gythiro. This policy is adapted from that project's policy and describes Subtwin only.

Subtwin is built to be private by design. It has **no account system, no developer analytics, no tracking, no advertising, and no server operated by the developer.** Everything runs locally on your device.

---

## What the extension does NOT collect

The developer does **not** collect, store, receive, sell, or share any personal or sensitive user data. Specifically, the extension does **not** collect:

- personally identifiable information (name, email, address, ID numbers);
- authentication information, passwords, or cookies. If you choose to use your
  own translation provider, the API key you enter is stored on your own machine
  and sent only to that provider: it is never transmitted to the developer, who
  has no server to receive it (see "Your own API key" below);
- financial or payment information;
- health information;
- your personal communications;
- your location;
- your general web browsing history or activity across sites.

There is **no developer-operated backend**. No data is ever sent to the developer.

---

## Data the extension processes locally

### 1. Your settings (stored locally in your browser)
Your display preferences: translation language, translation engine, subtitle position, fonts, colors, sizes, and on/off state, are saved using the browser's `chrome.storage.sync` API. This data stays in your own browser profile and is synced by **your browser account** across your own devices. It is **not transmitted to the developer** and contains no personal information.

### 2. Caption text (sent only to the service you chose: to translate, or, on your explicit click, to summarize)
To show a translated line, the extension reads the caption/subtitle text of the video you are **currently watching** and sends that text to a translation service **solely to obtain the translation**, which is then displayed back to you as an overlay. Depending on the engine selected in the settings: chosen by you, or picked per video by the default **Auto** mode:

- **Whole-track engine:** the translation is requested from **YouTube's own** caption-translation endpoint (`youtube.com/api/timedtext`), reusing the request the YouTube player itself already makes.
- **Smart-sentences engine:** the caption text is sent to **Google's public Translate endpoint** (`translate.googleapis.com`) to be translated.
- **Auto (default):** uses the Whole-track engine whenever the video's track can be translated, and the Smart-sentences engine otherwise. With no API key of your own configured, those two endpoints are the only ones ever contacted.
- **Your own provider (optional, off by default):** if (and only if) you enter an API key on the settings page and pick a provider, caption text is sent to **that provider's endpoint instead**, and to no one else. Which provider that is, is entirely your choice; their handling of the text is governed by their own privacy policy.
- **Your own custom endpoint (optional, off by default):** the "Custom (OpenAI-compatible)" provider sends caption text to **whatever server address you type in**, including a model server running on your own computer (`http://localhost` / `http://127.0.0.1`, e.g. Ollama or LM Studio; loopback requests do not leave the machine, which is why these two are the only plain-http addresses the field accepts). Where that text goes is decided by the address you entered, and by nothing else.

Only the caption text of the video you are actively watching is transmitted, and only for the purpose of translating it. The extension does **not** log, store, or transmit this text anywhere else, and the developer never receives it. Requests to YouTube's and Google's endpoints are handled by them under Google's own privacy policy: https://policies.google.com/privacy

**One exception, and it is announced before it happens:** when you export a video's subtitles as an SRT file *and* tick "translate with my own key", the **whole caption track** of that video is sent to your provider, not just the part you have watched. The extension shows you how many requests that will take and asks you to confirm before anything is sent, and the option is off by default.

**Word cards (only the single word, never a caption line):** when you mark a word as known, star it, or open its card in the Word Thesaurus, the extension saves a card for that word. To fill it, it sends **only that one word** (or, for phrase lookup, the few words you dragged across) to: Google's Translate endpoint (`translate.googleapis.com`, or your own provider if you turned on "use my AI model for words") for its meaning, and to translate the dictionary glosses and etymology into your language; **Wiktionary** (`en.wiktionary.org`, operated by the Wikimedia Foundation, https://foundation.wikimedia.org/wiki/Policy:Privacy_policy) for its etymology (for Chinese and Japanese also each character's origin); for Japanese, **kanjiapi.dev** for each kanji's readings and meanings; and, when no example came with it, **Tatoeba** (`api.tatoeba.org`, https://tatoeba.org/en/terms_of_use) for an example sentence. The card is stored in `chrome.storage.local` on your computer, next to your word lists, and is deleted when the word leaves both lists.

**The video-summary feature works the same way, and is likewise announced first:** choosing "Summary" in the player menu sends the **whole caption track** to the translation provider **you** configured, your own key, or your own custom endpoint; the free engines are never used for this, solely to produce the chapter summary shown back to you. The panel names that provider and the number of parts before anything is sent, nothing at all is sent until you press the button, and the developer never receives the text.

### 2b. The word card and your known words
When you hover a Chinese word, its reading and dictionary entry come from data bundled with the extension, so nothing is sent for them. The short translation shown on the card is requested from the same translation service as the subtitles. Words you mark as known, with their pinyin and translation, are stored in `chrome.storage.local` on that machine only. They are not synced or sent anywhere, and you can edit, export or clear the list on the settings page.

### 2b-2. Saved sentences, the transcript and backups
When you save a word or phrase from the player, its card also keeps the subtitle sentence it came from, that sentence's translation, the video's title, its address and the time in the video, so you can jump back to that moment from the Word Thesaurus. This is stored in `chrome.storage.local` on that machine only and is not sent anywhere. Practicing the words of your To study list keeps, with each word, how many times in a row you knew it and when to ask it next, in the same place and just as locally. The transcript panel is built from the subtitles already loaded for the video you are watching, and searching it happens in your browser. "Back up" on the settings page writes your settings, word lists and cards to a JSON file that your browser saves where you choose; "Restore" reads a file you pick. Neither uploads anything. Your API keys are left out of the backup file.

### 2c. Subtitle files you load
A subtitle file you open from the player menu or the popup is read in your browser and used only for that video. It is not uploaded or kept after you remove it or leave the page; its lines are translated like any other subtitle line.

### 2d. Subtitles read from the picture (optional)
Some videos have their subtitles burned into the picture instead of a subtitle track (most of bilibili, many uploads elsewhere). For those, the extension can read the subtitles from the video frame (OCR). It is on by default only on bilibili and only for videos without a subtitle track; on YouTube, Vimeo and Crunchyroll, and on MasterClass, X, Instagram and Facebook if you switched those sites on, it runs only after you turn it on (in the settings, in the player menu or from the notice it shows). It is never used on Netflix, Prime Video, Disney+, HBO Max, MUBI or Cinobo.

- **Only a strip of the video is read**, the area where subtitles sit (you can move it from the player menu; upright videos have an area of their own), never the rest of the page or the rest of the frame. The strip is copied from the video element a few times a second while the video plays and is read only when the text in it changes.
- **Built-in reader (default):** the strip is read on your computer by Tesseract, inside the extension. It is not uploaded anywhere. The first time a language is read, its recognition model (about 2 to 3 MB, data only, no code) is downloaded once from the public CDN `cdn.jsdelivr.net` and kept in the extension's own storage (IndexedDB) in this browser profile; that request carries only the model's file name.
- **Your AI model (optional):** if you choose it as the reader in the settings, the strip is sent **as an image** to the translation provider you set up with your own key, one request per new subtitle line, solely to get the text back. The provider's handling of it is governed by its own privacy policy.
- The text that comes out is then handled like any other subtitle line (section 2). Nothing from the picture is stored.

### 3. Spoken Captions text (optional, off by default)

The extension can read translated subtitle lines aloud (text-to-speech). This feature is **off by default**. It starts on your browser's own voices, which need no key; a cloud voice needs your own speech API key, entered on the settings page. While it is on, the **translated text of the line currently on screen** is sent to the **one speech provider you selected**: OpenAI, xAI (Grok Voice), Google (Gemini TTS or Cloud Text-to-Speech), Alibaba Cloud Model Studio (Qwen-TTS), ElevenLabs, Microsoft Azure Speech, Speechify, Fish Audio or Soniox, solely to synthesize the audio that is played back to you. If you choose **the browser's own voices** instead, the extension makes no request of its own and no key is involved: it hands the line to the browser and the browser decides how to speak it. Most of those voices are installed on your computer and speak the line there, so it goes nowhere. **A few are not.** Chrome also offers its own online voices (the ones whose names begin with "Google"), and for those the browser sends the line to its maker to be synthesized. The Web Speech API marks the difference with `localService`; the extension does not choose the voice for you, so which kind you are using depends on which voice you picked in the settings page. The text goes to no one else, is not stored by the extension beyond a small in-memory replay cache, and the developer never receives it. The provider's handling of the text is governed by its own privacy policy. Turning the feature off, or removing the key, stops all such requests.

### 4. Your own API key (optional)

If you choose to use your own translation or speech provider, the key you enter is stored with `chrome.storage.local` **on that machine only**. It is deliberately **not** put in `chrome.storage.sync`, so it is never uploaded to your browser account or copied to your other devices. It is used for one thing: the authorization header of requests to the endpoint you selected, the translation or speech requests themselves, and the request that lists that provider's models or voices for the settings page (which carries no subtitle text). It is never sent to the developer (there is no server to send it to) and it is never shared with any other provider. Deleting it in the settings page removes it from the machine.

---

## Permissions and why they are needed

- **`storage`**: to save your subtitle preferences locally (see above), and an API key you choose to add.
- **A font file you import** (settings page, "Import font file…") is copied into the extension's own storage in this browser profile (IndexedDB) so it keeps working after the original file moves; it is used only to draw subtitles on this machine, is not synced, is not sent anywhere, and deleting the entry on the settings page deletes the copy.
- **`fontSettings`**: to read the **names of the fonts installed on your computer** (`chrome.fontSettings.getFontList`), so the font picker offers only fonts that really exist there instead of a fixed list of names that may not. The list is read on your machine and used there, to build the picker and to check which of those fonts can draw your subtitle language; it is not sent anywhere. What is stored, in `chrome.storage.local` on that machine only, is your own list of chosen fonts, a small cache of which fonts can draw which subtitle language (so the check is not repeated), and the original languages of the last five videos you watched (so the settings page can start on them); none of it is synced or sent (font lists differ too much between computers to be worth syncing either). The same permission would also allow an extension to *change* the browser's default fonts for every website; this extension does not call any of those methods, and its test suite fails the build if such a call ever appears in the packaged code. Chrome shows no permission warning for this permission, which is why it is spelled out here.
- **Host access to `www.youtube.com`, `www.netflix.com`, `www.crunchyroll.com`, `www.primevideo.com`, the Prime Video pages of Amazon's stores (`www.amazon.*/gp/video/*`), `www.disneyplus.com`, `vimeo.com`, `player.vimeo.com` and `www.bilibili.com`** (content scripts): to display the bilingual subtitle overlay inside the player on those sites and read the subtitle track of the video you are watching (on Prime Video and Disney+, the subtitle text the player shows), or, where you allow it, the subtitle strip of the picture (section 2d). Nothing else on those pages is read or sent.
- **Optional host access to more video sites** (`*.hbomax.com`, `mubi.com`, `*.cinobo.com`, `www.masterclass.com`, `x.com`, `www.instagram.com`, `www.facebook.com` and `web.facebook.com`): **off by default.** The extension does nothing on these sites until you switch one on, in the settings (Sites) or in the popup, and Chrome asks you to grant that one site. From then on it does there what it does on the sites above: it finds the video you are watching, reads that video's subtitles or captions and draws the dual subtitles over it. To find the captions on X and Facebook it looks, inside your browser, through the data the page loads for the video's number and its caption links, and it keeps nothing else from that data. Posts, comments, messages, profiles and friends are never collected or sent. (If you save a word, its card keeps the video's title, as on every site, and on X that is the start of the post. It stays on your computer: section 2b-2.) Switching a site off in the settings gives the access back to Chrome.
- **`scripting`**: to run the subtitle overlay on an optional video site you switched on, and to stop running it when you switch the site off. It runs only the files that come with the extension, and only on the sites in the list above.
- **`activeTab`**: when you open the popup, Chrome lets it see the address of the tab you are on, for that moment only. It is used to offer "Turn on" when you are on one of the optional sites, and to say which site the popup is about. The address is not stored or sent anywhere.
- **`offscreen`**: to run the built-in picture reader (Tesseract) in a hidden extension page, because a service worker cannot run it. That page only reads the subtitle strips sent to it and has no access to websites.
- **Host access to `translate.googleapis.com`**: to fetch machine translations of caption text for the Smart-sentences engine (used automatically when YouTube's own track translation is unavailable, or when selected manually).
- **Optional host access to translation and speech providers**: the extension ships with access to none of them. Each provider's domain (including the endpoints used only for speech: `texttospeech.googleapis.com`, `*.tts.speech.microsoft.com`, `*.tts.speech.azure.cn`, `api.grok.com`, `api.elevenlabs.io`, `api.speechify.ai`, `api.fish.audio`, `tts-rt.soniox.com` and `api.soniox.com`, and the two loopback hosts `http://localhost` / `http://127.0.0.1`, which exist solely so a model server on your own machine can be used and whose traffic does not leave that machine) is listed as an *optional* host permission, and Chrome asks you to grant it at the moment you press "Save and test" for that provider. A provider you never choose is never contacted and never granted anything. A custom endpoint on any other domain is not in this list at all: requests to it are only possible if that server itself opts in via CORS.

The extension requests the narrowest permissions needed for these features and nothing more. It does not request access to your other tabs, your browsing history, or any other websites.

---

## Data sharing

No user data is sold or shared with third parties. The only outbound data is the caption text of the video you are watching and, for a feature you turned on, what is made from it: sent to the translation service **you** have chosen (YouTube's own translation or Google Translate by default, or your own provider if you configured one) **exclusively to produce the translation you asked for**; only if you turned Spoken Captions on, the translated line sent to the speech provider you picked, exclusively to synthesize its audio; and only when you press the summary button, the caption track sent to the provider you configured for it, exclusively to produce the summary shown back to you. Your API key travels with those requests as their authorization header and nowhere else.

---

## Donations

Subtwin is free. The Support page of the settings, the website and the version of the Android app you download directly have links to Ko-fi and PayPal. They are plain links: nothing is sent when you see them, and if you open one, what you do there is between you and Ko-fi or PayPal, under their own privacy policies. No payment passes through Subtwin. If you donate, the developer sees what Ko-fi or PayPal show to anyone who receives a payment, such as the name you gave, the amount and your message. The Android app from Google Play has no donation links.

---

## Limited Use

The use of information received through this extension adheres to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the **Limited Use** requirements. Caption text is used only for the extension's single, user-facing purpose: presenting the captions of the video you are watching in your language: shown on screen as bilingual subtitles and, at your request, read aloud or condensed into a summary, and is never used for any other purpose, transferred to the developer, or sold.

---

## Subtwin for Android (`app.subtwin`)

Subtwin for Android follows the same privacy design as the browser extension: **no accounts, no ads, no developer analytics, and no developer-operated server.**

### 1. Android Accessibility Service (prominent disclosure and scope)
Subtwin uses Android's `AccessibilityService` API solely to show dual subtitles, word lookups and optional spoken captions over video playback. Before sending you to Android Accessibility settings, the app displays an in-app prominent disclosure and asks for your explicit consent.

- **Supported video apps only:** The service is restricted in its manifest configuration to YouTube, Netflix, Crunchyroll, Prime Video, Disney+, Vimeo, bilibili (including bilibili international and HD variants), HBO Max, MUBI, Cinobo and MasterClass. It is not active in other apps. Instagram, Facebook and X are off by default. Only if you turn one on in the app does Android send Subtwin its events, and Subtwin reads the screen in it only while a video fills the screen: Reels in Instagram, videos opened in full screen in Facebook and X. While no video fills the screen, nothing on the screen of these apps is read.
- **No keylogging or form reading:** Subtwin never reads passwords, text fields, notifications, messages or personal app content, and does not change system settings or perform automated clicks on your behalf.
- **Reading subtitles:** On YouTube, Subtwin reads only the caption text node exposed by the player. On apps that do not expose subtitle text in the accessibility tree, Subtwin captures only the subtitle strip of the screen (Android 11+ `takeScreenshot`) while a video is playing, blacking out the status bar and Subtwin's own overlay.

### 2. Text recognition (OCR) on Android
- **On-device reader (default):** By default, subtitle strips are read locally on your phone using Google ML Kit (Chinese and Latin bundled inside the app; Japanese, Korean and Devanagari models downloaded on demand through Google Play Services). Screenshots never leave your phone and are discarded from memory immediately after recognition.
- **Your AI model (optional, off by default):** Only if you explicitly switch the subtitle reader to your own AI model in Settings is the cropped subtitle strip sent as a JPEG image to the AI provider you configured, solely to transcribe the subtitle text. That provider's privacy policy governs its handling of the image.

### 3. Translation, Spoken Captions and Word Cards on Android
- **Translation:** Subtitle lines currently on screen are sent to Google's public Translate endpoint (`translate.googleapis.com`) by default, translated offline with on-device ML Kit models when you choose the phone translator (or as an offline fallback when models are installed), or sent to your own API provider / local LAN server (such as Ollama or LM Studio on your home Wi-Fi) if you configure one in Settings.
- **Spoken Captions (optional, off by default):** Uses your phone's built-in Text-to-Speech voices by default (no network request from Subtwin). If you configure a cloud speech provider with your own API key, only the line being spoken is sent to that provider to synthesize audio.
- **Word cards and examples:** When you tap a word in a subtitle, Chinese dictionary entries come from offline data bundled in the app; meanings use your chosen translator, and optional example sentences are fetched for that single word from **Tatoeba** (`api.tatoeba.org`, https://tatoeba.org/en/terms_of_use).

### 4. Local storage, API keys and backups on Android
Your settings, saved vocabulary lists and any API keys you enter are stored locally in app-private storage (`SharedPreferences` / internal files). Android cloud backup (`android:allowBackup="false"`) and device-to-device transfer of your settings/keys (`data_extraction_rules.xml`) are disabled. Manual backup files you export from the Words tab never include your API keys. You can delete all saved data at any time by clearing the app's storage or uninstalling the app.

### 5. Google ML Kit and Google Play Services diagnostics
Subtwin for Android includes Google ML Kit libraries for on-device text recognition, language identification and on-device translation. As part of Google ML Kit's standard SDK behavior, ML Kit may send limited operational diagnostics (such as model download/initialization status, inference latency and an installation-scoped identifier) to Google Play Services, governed by Google's privacy policy: https://policies.google.com/privacy. Subtwin adds no third-party analytics, crash-reporting or advertising SDKs of its own.

---

## Website and email

Subtwin's website is https://subtwin.stream. It is a static page with no cookies, no analytics, no tracking scripts and no forms. It is served by Cloudflare, which, like any web host, handles the technical connection data (such as your IP address) needed to deliver the page, under Cloudflare's own privacy policy: https://www.cloudflare.com/privacypolicy/. After a feature update (for example 1.6 to 1.7) the extension opens this site's "What's new" page once, so the page view reaches Cloudflare like any other visit. The address carries only the new version number and the page language (`en` or `zh`), never anything about you or what you watch. You can turn this off in the popup with "Open release notes after updates"; smaller updates only show a NEW badge on the icon.

If you write to an address at `subtwin.stream` (for example bugs@, ideas@ or hello@), your message is forwarded by Cloudflare Email Routing to the developer's personal inbox. Your email address and what you write are used only to read and answer your message and to fix or improve Subtwin. They are not added to any mailing list, not shared with anyone else, and you can ask for the conversation to be deleted at any time.

## Children's privacy

Subtwin collects no personal data from anyone, including children.

## Changes to this policy

If this policy changes, the updated version will be posted at this URL with a revised effective date.

## Contact

Questions or concerns: write to hello@subtwin.stream.

---

*Not affiliated with, endorsed by, or sponsored by YouTube, Google LLC, Netflix, Inc., Crunchyroll, LLC, Amazon.com, Inc., Disney, Vimeo.com, Inc., bilibili, HBO Max, MUBI, Cinobo, MasterClass, X or Meta Platforms, Inc. "YouTube" is a trademark of Google LLC, "Netflix" of Netflix, Inc., "Crunchyroll" of Crunchyroll, LLC, "Prime Video" of Amazon.com, Inc., "Disney+" of Disney Enterprises, Inc., "Vimeo" of Vimeo.com, Inc., "bilibili" of Shanghai Kuanyu Digital Technology Co., Ltd., and "Instagram" and "Facebook" of Meta Platforms, Inc. HBO Max, MUBI, Cinobo, MasterClass and X are trademarks of their owners.*
