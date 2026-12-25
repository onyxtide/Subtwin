<div align="center">

<img src="icons/icon128.png" width="110" alt="Subtwin icon: a speech bubble with two subtitle lines">

# Subtwin

**Learn languages with dual subtitles: the line you are learning and your own language, together on screen.**

YouTube · Netflix · Crunchyroll · Prime Video · Disney+ · HBO Max · MUBI · Cinobo · MasterClass · X · Instagram · Facebook · Vimeo · bilibili · subtitles read from the picture · word cards in any language · Word Hovering · Spoken Captions · your own AI providers

[简体中文](README.zh-CN.md)

</div>

> [!NOTE]
> Subtwin is on the [Chrome Web Store](https://chromewebstore.google.com/detail/subtwin-dual-subtitles-fo/pbgldknkmfeajmkpiciobbjaokcieamd). It started as a fork of [Dual Subtitles for YouTube](https://github.com/Gythiro/yt-dual-subs) by Gythiro (MIT License) and is now an independent project. This repository holds version 1.10.1. It is not affiliated with that extension, nor with YouTube, Netflix, Crunchyroll, Amazon (Prime Video), Disney+, Vimeo, bilibili, HBO Max, MUBI, Cinobo, MasterClass, X, Meta (Instagram, Facebook) or Google.

## 🆕 New in 1.10

| | |
|---|---|
| 📺 **Seven more sites, when you want them** | **HBO Max**, **MUBI**, **Cinobo**, **MasterClass**, **X**, **Instagram** and **Facebook**. They are off until you switch one on, in Settings, *Sites* or in the popup while you are on that site, and Chrome asks you once per site. A site you never switch on is never touched. |
| 📱 **Upright videos** | Captions burned into a tall video (Reels, Shorts and the like) sit higher and are smaller. The picture reader now has an area of its own for them and reads small lines there too. |
| 🔴 **Live videos say so** | On a live stream Subtwin used to say there was no subtitle track. It now says that live subtitles are not supported, and starts working once the recording is up. |
| 🩷 **A Support tab** | Support has its own page in Settings, with a pixel heart. |

How the new sites work:

| Site | Where the lines come from |
|---|---|
| HBO Max, MUBI, Cinobo | The subtitles the player shows, read as text: turn them on in the player first. Their picture is protected, so it cannot be read. |
| MasterClass | The player's subtitles. |
| X, Facebook | The video's own captions, often automatic. Captions inside the picture can be read as well. |
| Instagram | Instagram gives no caption file, so only captions inside the picture, once you turn on *Read subtitles in the picture* in the player menu. |

Facebook and HBO Max were tried on the real sites. MUBI, Cinobo, MasterClass and X were checked on imitation pages built like their players, and Instagram's reels need an account we could not test with, so if something is off there, please [tell us](https://github.com/onyxtide/Subtwin/issues).

<img src="docs/screenshot-sites.png" width="560" alt="The Sites page in Subtwin's settings: seven sites that are always ready and seven more, each with a switch and a line about where its subtitles come from">

**Fixed in 1.10.1**

- **Two languages on HBO Max, whatever subtitles you pick.** On the sites where Subtwin reads the lines off the player (HBO Max, MUBI, Cinobo), it did not know which language they were in. With subtitles in your own language you got one line, and with any other you got that language instead of the one you are learning. It now recognises the language from the lines and always shows your pair.
- **A clear word about double translation.** When the subtitles are in neither language of your pair, each line is translated twice. The notice now says so in plain words, tells you to pick one of the two if you can, and warns that your AI provider may charge double. It goes away once you do.
- **− and + make both lines larger.** The popup has the same two buttons as the player menu. They move both lines, and a learning line that was the smaller one catches up.
- **Smaller AI models keep to your pair.** Models like Gemini Flash Lite sometimes answered in English or in the wrong language of the pair. The language is now the last thing they are told, an answer in the wrong writing is asked for once more, and earlier wrong lines are no longer given to them as an example.
- **Less waiting.** Subtwin now asks each provider's model to think as little as it can before answering, and some think at length unless told not to. On sites read off the player a line is sent sooner, and when both languages are needed they are asked for side by side.

**Fixed in 1.10.0**

- **Voices and models you fetched stay.** The list of voices for xAI (Grok Voice) and other speech services, and the list of models for translation services, disappeared when you changed the language pair or the service, or opened the settings again. They are now kept until you fetch them again or remove the key.
- **Live channels.** `youtube.com/@channel/live` addresses are recognised as the video they show.
- **Review link.** "Write a review" in the popup opens Subtwin's own page in the Chrome Web Store.

<details>
<summary>New in 1.9</summary>

| | |
|---|---|
| 🃏 **Practice your words** | The *To study* list in the Word Thesaurus has a Practice button. It asks one word at a time, by the word, its meaning or its sound, then shows the whole word card with the sentence you met it in. Each right answer makes the wait before the next one longer (1, 2, 4, 8, 16, then 32 days); a missed word comes back in the same round. Works with the keyboard, and stays on your computer. |
| 🔠 **Subtitle size in the player** | The player menu has − and + for the subtitle size. A new switch in the popup scales the subtitles with the player, so they are larger in full screen and smaller in a small window. |
| 📋 **Copy the transcript** | One button copies every line with its time and translation. |
| 🔌 **Use a provider right away** | After "Save and test" succeeds, a button switches the subtitles to that provider. No trip to the popup. |
| 🗣️ **Grok Voice** | xAI's voices for Spoken Captions and word hovering, with your own key. |

<img src="docs/screenshot-practice.png" width="560" alt="Practice in the Word Thesaurus: the Chinese word 学习 with its pinyin, its meaning and the sentence it came from, and the buttons Again, Got it and Mark as known">

**Fixed in 1.9.0**

- **The line you are watching goes first.** With your own AI model, the line on screen no longer waits behind lines being translated ahead, a download or a summary.
- **A line that failed is asked again.** When the translation service stumbles, the line on screen is tried again a few times while it stays there, and page-text mode no longer leaves the previous translation under a new line.
- **A wrong key says so.** xAI and Google answer a wrong key in an unusual way, and Subtwin blamed the model or the address. It now says the key was refused. The voice list shows the service's own words too.
- **Answers with a full-width bar.** Some models number their lines with "｜" instead of "|", and the number showed on screen.
- **Transcript that stays where you put it.** Dragging its scrollbar or scrolling with the keyboard is no longer undone by the next line.
- **Summary stops when it must.** With a refused key or no credit left, it stops at once and says why.
- **bilibili's next video.** Going to the next video could show the old video's subtitles for a moment or leave the new one with none.
- **Popup.** The preview shows the two languages you picked (it showed the same English sentence twice for English readers), and it stays in view while you style the lines, as does the header. "No subtitle track found" now shows with a translation engine picked by hand too.
- **Settings.** Getting started asks for both languages, and Translation languages begins with them. Long word lists open faster and the keyboard keeps its place in them. Adding a word that is on the other list keeps its meaning and sentence. A star pressed twice no longer leaves a word card behind.

</details>

<details>
<summary>New in 1.8</summary>

| | |
|---|---|
| 🖼️ **Subtitles in the picture** | Many videos, most of bilibili among them, have their subtitles burned into the picture instead of a track. Subtwin can now read them from the video frame (OCR) and show them as dual subtitles with pinyin and your translation. It reads only a strip of the video where subtitles sit, never the rest of the page, and you can drag that strip into place from the player menu. The built-in reader runs on your computer and downloads each language's model once (about 2 MB); for hard backgrounds you can let your own AI model read the strip instead. |
| 📺 **Four more sites** | **bilibili** and **Vimeo** (their subtitle tracks, or the picture when there are none), **Prime Video** and **Disney+** (their own subtitles, read as text). Each gets the player button, the quick menu and the word cards. |
| 💬 **An offer, not a surprise** | When a video has no subtitle track, Subtwin asks once whether to read the picture. Picture reading is on by default only for bilibili; turn it on for YouTube, Vimeo or Crunchyroll in Settings, *Subtitles in the picture*. |

When you update, Chrome asks for permission to read the four new sites. Netflix, Prime Video and Disney+ protect their picture, so it is never read there.

**Fixed in 1.8.6**

- A word card or an AI picture read asked right after a translation no longer fails as "rate limited" (and the AI picture reader no longer pauses for 20 seconds because of it). It now waits the quarter second between requests instead.
- An "mm" alone between two pauses in YouTube's automatic captions shows as a hesitation, no longer as YouTube's "millimetres".
- After switching the language in picture or page-text mode, the AI model is no longer shown earlier lines translated into the old language.
- The AI picture reader gets the whole subtitle strip, so a first or last letter the line finder missed is still in what it reads.

**New in 1.8.5**

- **Your AI model follows the conversation.** With your own AI model or DeepL, each line is now translated together with the two or three sentences before it and the translation they got. So "you", "she", "he" and polite or familiar address stay the same from line to line, and a name keeps the spelling it was given. This works while you watch, when Subtwin reads the picture, for your own language in third-language mode, and in the SRT download (each part starts with the end of the one before). After 20 seconds of silence the context starts fresh. Each request gets a few lines longer, so it costs slightly more with a paid model.

**Fixed in 1.8.4**

- **Sharper picture reading.** Small white lettering in a thin black border, a capital at the start of a line (I, Θ, Π), thin strokes (the left part of 情, a full stop) and white text on a grey box over a bright scene are now read. On our benchmark of 30 synthetic subtitle frames in Chinese, English, Greek and Japanese, 27 read exactly (22 in 1.8.3), the character error rate fell from 20% to 4%, and frames with no subtitles still give no reading. A line that leaves the picture while it is being read is no longer shown late.
- **Auto-generated YouTube subtitles in step.** Both lines now show the same stretch of speech: when YouTube's translation is cut differently from the captions, the translation line no longer shows one fragment under a three-fragment sentence, the reader's own line comes with it instead of a second later, and Greek or Cyrillic fragments join with their spaces. A thinking sound written "mm" is no longer translated as millimetres (毫米, μμ.).
- **Punctuation that says who speaks.** "He told me:" and the quoted line after it are translated as one sentence (a line ending in a colon or comma, an open quote, or a sentence running on in lower case), the Greek question mark ";" ends a sentence, and picture reading keeps opening quotes (“ « 「). Your own AI model is told to keep quoted speech apart and to read hesitations and mishearings in automatic captions for what they are.
- **"Prefer the picture" means it.** With picture reading preferred for a site, Subtwin reads the picture even when the site has a subtitle layer of its own.
- **Vimeo, Prime Video and Disney+.** A related video's preloaded settings on Vimeo no longer replace the subtitles of the one you watch; Prime Video works on amazon.nl, amazon.se and amazon.pl; on Disney+ the overlay mounts beside the player and the video's sound ducks under Spoken Captions again.
- **Fewer false alarms.** A line skipped before it was spoken no longer counts as a voice failure, so the browser voice takes over only when the service really fails.
- **Export and settings that keep their word.** An older export can no longer cancel a newer one, a reopened popup shows the result, and a loaded subtitle file is what gets exported. Settings: the custom voice server's preview, the model after deleting a key, the voice list after a language change, backup restore and the Thesaurus highlighting all behave.
- **Easier to use.** Pause after each line holds the line it stopped on; pronunciation off keeps word cards; panels and toasts sit above the lines on every site; the player button follows full screen; the read area editor has Cancel, Escape and resizing; transcript rows work from the keyboard. About 3,400 interface strings that still showed in English are now translated (machine translated, a first pass) in every language.

**New and fixed in 1.8.3**

- **Your language even when the subtitles are in neither of yours.** With only English subtitles while you learn Chinese, Subtwin shows Chinese on top and your own language below, each translated from the English. It is now one switch in the popup and in Settings (*Translate into my language when the subtitles are in neither of my languages*), and a checkbox in the player menu that appears only on such a video. Each line is then translated twice, so a paid AI model costs more and the lower line can lag; switch it off to keep the subtitles' own language below.
- **Word cards stay on screen.** A long word card no longer runs off the top of the window when the page is scrolled or the line sits low. It opens above the word when it fits there, below when it fits there, and otherwise on the roomier side, cut to fit and scrollable inside.
- **"Turn the subtitles on" said out loud.** Subtwin works from the video's own subtitles. When none come and none show on screen for a while of playing (subtitles off in the player, or a video without any), a notice says so, names the site's player and offers to load your own subtitle file, instead of an empty overlay that looks like a translation fault.
- **Spoken Captions never fall silent.** When your chosen voice service fails (no key, a refused key, no audio, no network), the browser's own voice reads instead for the rest of that video, a notice says so with a link to Settings, and the popup shows it. Your choice in Settings stays as it is: the service is tried again on the next video or as soon as you change its key or voice.

**Fixed in 1.8.2**

- **Off on one site, on everywhere else.** The player button now turns Subtwin off only on the site you are on, so you can keep YouTube plain and still get dual subtitles on bilibili. When a site is off, the popup on that site says so and turns it back on with one click.
- **Picture reading keeps up.** A new line in the same place as the last one no longer leaves the previous line on screen. The reader finds the line wherever it sits in the strip, in white, yellow, coloured or dark lettering, and reads it even while the scene behind it moves. On our test videos the right line is on screen about three times as long as in 1.8.1.
- **OpenAI's newer models work.** Models that accept only their default sampling setting (the GPT 6 family and other reasoning models) no longer fail "Save and test": Subtwin adjusts the request once and remembers it for that model.
- **Clear words for the wrong kind of model.** Picking a transcription, speech, image or embedding model now says plainly that it is not a chat model Subtwin can use, and those models no longer appear in the list.
- **Suggested models you can rely on.** The suggested models for each provider were checked against the providers' own pages. Groq now suggests its free-tier gpt-oss models (its Llama models left the free plan), and Gemini, Qwen and Mistral suggest only current model names.

**Fixed in 1.8.1**

- **Claude works.** Your own Anthropic key now talks to Claude through Anthropic's own API. Haiku 5.5 and Sonnet 5.5 refused every request before ("the endpoint refused the request"), because they do not accept the sampling setting Subtwin sent.
- **The second line under subtitles read from the picture.** After a video with English auto-captions, Chinese read from the picture was "translated" into Chinese and the line stayed empty. It now follows the language the reader reads, shows "…" while the translation is on its way, and starts the translation without the half-second typing wait.
- **No flicker on bright frames.** One bright frame behind the text no longer blanks the line, and a line that leaves the picture while it is still being read is not painted afterwards.
- **One sentence at a time on fast YouTube talkers.** With YouTube's own translation of auto-captions, the learning line could pile up three sentences over one fragment of the original. It now stops at a full stop in the translation, three fragments or about 16 words. Spoken Captions still read whole sentences.

</details>

<details>
<summary>New in 1.7</summary>

| | |
|---|---|
| 📜 **Transcript** | Every line of the video in a panel beside the picture, with its translation. The current line stays highlighted, a click jumps to any line, and a search box finds any word. Open it from the player menu. |
| 🧩 **Phrase lookup** | Press on one word and let go on another: the card opens for the whole phrase, so idioms and set expressions get their own meaning. |
| 🗣️ **Shadowing** | *Pause after each line* stops the video at the end of every line so you can say it back. Optional study keys: **A** previous line, **R** the same line again, **D** next line. |
| ⏸️ **Pause while reading** | The video can wait while a word card is open and go on when it closes (Word Hovering). |
| ✂️ **Sentence mining** | Words you star or mark known keep the sentence they came from, its translation and a link back to that second of the video. You see them in the Thesaurus, the CSV and the Anki back. |
| 🙈 **Active recall** | Blur the line in your own language until you point at it. |
| 💾 **Backup and restore** | Settings, word lists and saved word cards in one file (API keys are never in it). Restoring adds the file's words to yours. |
| 🎨 **Looks** | The theme you pick now paints the player menu and word cards too. Word cards are see-through with a soft entrance and a thin scrollbar, the popup has quick looks (Cinema, High contrast, Warm) and a pronunciation switch, pinyin can show tone colours, and the live card shows the HSK level. |
| 🔧 **Fixes** | Arabic words ending in -an read right (marḥaban), 你好啊 stays one greeting, Cantonese cards no longer show Mandarin pinyin, and with your AI model on, Japanese, Cantonese, Arabic, Persian, Urdu and Hebrew readings follow the whole sentence. The key *Test* button and the voice lists in Settings work again. |

</details>

<details>
<summary>New in 1.6</summary>


| | |
|---|---|
| 🗂️ **Word cards in the Thesaurus** | Every word you mark or star keeps its full card: reading, meaning, characters with their parts, roots and an example. Click a word in the Thesaurus to open it. Glosses come in your own language. |
| 🌱 **Roots for every language** | Etymology from Wiktionary (Greek words show their Ancient Greek roots, Russian its Old East Slavic ones, and so on), kanji readings and meanings from KANJIDIC2, and real example sentences from Tatoeba. Japanese cards show the word's hiragana, katakana and kanji parts. Chinese cards add each character's origin (oracle-bone and Shuowen forms, how it was put together, its traditional form) and the word's HSK 3.0 level. |
| 🃏 **Anki gets the whole card** | The back of each Anki note is the full word card, not just the meaning. Export follows the list and the language you picked, and a language filter becomes its own Anki sub-deck. |
| 🛟 **Safer removal** | The × asks first, then the word stays greyed out for 5 seconds with an undo arrow. Turn on the Select switch to pick several words, or a whole language, and remove them in one go. Clear this list (in red) asks the same way and gives the same 5 second undo. |
| 🌍 **Languages from your pairs** | The Thesaurus language list shows the languages of your saved pairs, even before they have words, with a count for each. |
| ⚠️ **Honest warnings** | Subtitles in a third language (say Spanish on a Chinese show while you read Greek) now get a notice: each line is translated twice, with a one-click switch to show the subtitles as they are. Lines still on their way pulse softly, and if translations keep arriving late, a notice says why. |
| ⚡ **Faster third-language lines** | Your own-language line is now fetched a dozen lines at a time in one request, so both lines arrive together instead of one lagging behind. |
| 🧭 **Tidier settings** | The sidebar now follows the order you set things up: Getting started, Translation languages, Translation service, Spoken Captions, Word Hovering, Word Thesaurus, Subtitle fonts, About. |

**🔧 Reliability fixes (after an outside review of 1.6)**

| | |
|---|---|
| 🀄 **Chinese words split right** | Pinyin follows real word boundaries (你 好 恶毒, not 你好 恶 毒), rare characters no longer shift the readings of a whole line, and Chinese-language videos only get pinyin when Chinese is what you are learning. |
| 🔤 **Better readings for other scripts** | Korean, Japanese, Greek, Hindi and other Indic scripts, Arabic, Hebrew, Amharic and Armenian are romanized more accurately, and Japanese verbs keep their endings (食べ, not 食 + べ). |
| 💬 **Cleaner subtitle text** | Furigana and other ruby readings no longer run into the line (東京, not 東京とうきょう), two people speaking at once stay two lines, Thai, Khmer, Lao and Burmese lines no longer get stray spaces, and WebVTT comments, HTML entities and lines like "x < 5" read as written. |
| 📺 **Episode changes** | Netflix and Crunchyroll no longer show the previous episode's subtitles (or the next episode's, fetched early) on the one you are watching. Subtitles that only hold signs fall back to the full captions. |
| 🗂️ **Word lists that keep every change** | Marking words quickly, or in the player and the Thesaurus at the same time, no longer loses one of them. |
| 🔊 **Volume and voices** | The video volume always comes back after a line is read aloud, browser voices no longer go silent after a pause, Hebrew and Norwegian voices list properly, and reasoning models' hidden thinking never shows up in subtitles. |

**🪛 Second pass: the smaller items**

| | |
|---|---|
| 🌐 **All 86 languages fully set up** | The 36 languages added in 1.1 (Georgian, Armenian, Amharic, Khmer, Burmese, Tibetan, Kazakh, Cantonese and the rest) now have their own font checks, font previews, voice samples and Tatoeba codes, plus more Google and Azure voices (Gujarati, Kannada, Malayalam, Punjabi, Cantonese, Georgian, Khmer, Lao and others). |
| 🔡 **Imported fonts** | A font you import never shows its internal name in the player, and a font that failed to load is not asked for again on every line. |
| 🎨 **Skins and settings** | Switches stay readable on every skin, warnings in the Thesaurus export look like warnings, and the settings tabs work with the keyboard and screen readers. |
| ▶️ **YouTube** | Embedded players, Shorts titles, captions after switching videos and downloads started just before a video change all follow the video you are actually on. |
| 🗣️ **Spoken Captions** | A word said on hover waits for the spoken line to finish, a slow word reply never plays over the next one, the volume hold follows the playback speed, and Qwen's global platform (or Azure China) is asked for by its own address. |
| 🃏 **Word cards** | Chinese works under any language code, words missing from CC-CEDICT keep their meanings, long cards translate in parts instead of staying English, and Chinese double dashes become one comma. |
| 🔌 **Own-key services** | A request that timed out is not sent (and billed) a second time, DeepL handles sentences of more than 50 lines, and local servers at `http://[::1]` count as local. |

</details>

<details>
<summary>New in 1.5</summary>

| | |
|---|---|
| 🖱️ **Word Hovering tab** | Everything that happens when you rest the pointer on a word now has its own page: the reading over words, the word card, and the word said aloud. |
| 🔇 **Word sound on or off** | Say each word on hover, or keep it silent and just read the card. One switch, also in the popup. |
| 🗣️ **A voice for words** | Words can use your browser's voice, the same voice as Spoken Captions, or a voice just for words from any provider you set up. Spoken Captions has a matching switch: *Use this voice for word hovering too*. |
| 📚 **Thesaurus speaks the same way** | The Word Thesaurus says its words with the word voice you picked. |
| 🎙️ **More voices** | Speechify, Fish Audio and Soniox, plus Microsoft's MAI-Voice 2.1 through Azure Speech, join Gemini TTS, Google Cloud, OpenAI, ElevenLabs, Qwen-TTS and custom endpoints. |
| 🔤 **Easier to read** | A bundled UI font (Inter) and larger text across the popup and settings. |

<p align="center">
  <img src="docs/screenshot-word-hovering.png" width="720" alt="The Word Hovering settings page: reading over words, word card and a voice just for words">
</p>

</details>

## ✨ What it does

**Two lines, one layer.** The language you are learning sits on top, your own language below. The site's own subtitles are hidden so nothing overlaps, and lines change with whole sentences rather than word by word.

**For learners**
- **Learning language + My language.** Pick the language you study and the language you read. If a show only has subtitles in a third language (say English while you learn Chinese), Subtwin translates that line into both, so you still see Chinese on top and your language below. It tells you when that happens, since every line is then translated twice.
- **Readings only where you need them.** Lines show a reading over the words you don't know yet: pinyin for Chinese, romaji for Japanese, romanization for Korean, and Latin letters for Russian, Greek, Hindi, Arabic, Hebrew, Thai and many more. Press Known on the word card and its reading goes away (a plain click on a word does nothing, so a stray click while watching changes nothing).
- **Word card on hover.** Hover a word to see its reading, a translation into your language and dictionary senses. Chinese words also get measure words and each character with its components and a memory hint.
- **Hear the word.** Each word can be said aloud on hover, with its own voice, or stay silent. Settings live in the Word Hovering tab.
- **Word Thesaurus.** Your *Known* and *To study* words in one place, each with its saved word card (reading, meaning, characters and their parts, roots, an example), to edit, listen to and export to CSV or Anki with the whole card on the back. *To study* has a practice mode that brings each word back when you are about to forget it.
- **Language pairs.** Save the pairs you study (say Chinese → Greek and Spanish → Greek) and switch with one click.
- **Spoken Captions, at the video's speed.** Lines can be spoken in the learning language or in yours. The voice follows the player's speed (0.25x to 4x), so slow-motion practice stays in sync.

**Bring your own AI**
- **Translation**: free by default (the site's own track or Google Translate), or your own key for DeepSeek, OpenAI, Gemini, Claude, Grok, Kimi, GLM, Qwen, Doubao, SiliconFlow, OpenRouter or DeepL. Local models through Ollama or any OpenAI-compatible endpoint also work.
- **Voices**: your browser's own voices with no key, or Gemini TTS, Google Cloud, Azure Speech (with MAI-Voice), OpenAI, Grok Voice, ElevenLabs, Speechify, Fish Audio, Soniox, Qwen-TTS or a custom endpoint. Spoken Captions and word hovering can use different voices. See [docs/providers.md](docs/providers.md).
- Switch provider any time. Keys stay on your computer (see [Privacy](#-privacy)).

**Everywhere you watch**
- **YouTube, Netflix, Crunchyroll, Prime Video, Disney+, Vimeo and bilibili**, each with an on/off button in the player and a small menu for quick settings.
- **HBO Max, MUBI, Cinobo, MasterClass, X, Instagram and Facebook** too, once you switch them on in Settings, *Sites*.
- **Subtitles burned into the picture** (bilibili and many uploads) are read from the video frame, only in the strip where subtitles sit, and translated like any other line.
- **Your own subtitle files** (SRT, WebVTT, ASS/SSA) for episodes or dubs that come without subtitles, with a timing shift of ±0.5 s per click.
- **Move and resize** the subtitle box by dragging it or its edges; it works in fullscreen too.
- **Styling per line**: font, size, colours, outline, spacing and order, with a live preview.
- **44 interface languages** and several colour themes.

## 🚀 Install

**[Add Subtwin from the Chrome Web Store](https://chromewebstore.google.com/detail/subtwin-dual-subtitles-fo/pbgldknkmfeajmkpiciobbjaokcieamd)**. It is free, and Chrome keeps it up to date. In Microsoft Edge, allow extensions from other stores first.

### From the source (developer mode)

To run the code from this repository instead:

1. Download this repository (green **Code** button → **Download ZIP**) and unzip it, or `git clone` it.
1. Open `chrome://extensions` and turn on **Developer mode** (top right).
1. Click **Load unpacked** and select the folder that has `manifest.json` directly inside it.
1. Open a video on YouTube, Netflix, Crunchyroll, Prime Video, Disney+, Vimeo or bilibili and turn on subtitles. For the other sites, open Settings, *Sites* first.

It works in Chrome, Edge and other Chromium browsers, version 111 or later.

## 📱 Android (preview)

Netflix does not play in Android browsers, so the phone version is a separate
native app: it reads the subtitles of the YouTube, Netflix, Crunchyroll, Prime
Video, Disney+, HBO Max, MUBI, Cinobo, MasterClass, Vimeo and bilibili apps, and
of Instagram, Facebook and X once turned on (YouTube as text, the others with
on-device OCR), and shows dual
subtitles with pinyin and offline readings, word cards, recent lines and Spoken
Captions over the video. Like the extension, it can translate subtitles that are
in neither of your languages into yours, and tells you when a video shows no
subtitles. Since 0.9.0 it has most of the extension's features too: character
parts and example sentences on word cards, AI word cards, phrase lookup, the
extra voices, an AI reader and a hand-set read area for OCR, the six skins and
the extension's 44 interface languages. 0.10.0 adds a preview of the panel in its
settings, a quick settings button, lines that stay long enough to read, a play
button for each recent line, editable words and Grok Voice. 0.11.0 adds HBO Max,
MUBI, Cinobo, MasterClass, Instagram, Facebook and X, which are untested on a real
phone so far. Its word lists back up to the same file as the
extension, so words move between Chrome and the phone. It is in testing; see
[android/README.md](android/README.md).

## ⚙️ Using it

- **Toolbar icon**: the popup with languages, translation engine, layout and per-line styling.
- **Gear icon** in the popup: the full settings page (languages, sites, translation service, Word Hovering, Word Thesaurus, Spoken Captions, fonts, support, about).
- **Player button**: turns Subtwin on or off on that site (the other sites keep their own setting). The arrow next to it opens the quick menu (Spoken Captions, load a subtitle file, read the subtitles in the picture and where they are, where the subtitles come from).
- **Drag** the subtitle box to move it, drag its edges to resize it, and double-click the handle to reset it.

## 🔒 Privacy

No analytics, no tracking, no accounts and no server of ours. Subtitle text leaves your browser only for the services you choose: the translation service, and only if you turn them on, the voice service and the provider you ask for a summary. Reading subtitles from the picture happens on your computer; only if you pick your own AI model as the reader is the subtitle strip sent to it as an image. Settings live in `chrome.storage.sync`. API keys and your known-words list stay in `chrome.storage.local` on your computer and are never synced. Full policy: [PRIVACY.md](PRIVACY.md) (also at [subtwin.stream/privacy](https://subtwin.stream/privacy)). Website: [subtwin.stream](https://subtwin.stream). Bugs and feedback: bugs@subtwin.stream.

## 🛠 Development

Plain JavaScript and CSS, with no build step.

| Path | Role |
|---|---|
| `sites/<site>/site.js` | Site adapter for YouTube, Netflix and Crunchyroll: finds the player and the subtitle tracks |
| `sites/generic/` | One adapter for bilibili, Vimeo, Prime Video and Disney+ |
| `sites/more/` | One adapter for the sites the reader switches on (HBO Max, MUBI, Cinobo, MasterClass, X, Instagram, Facebook); `background.js` registers it for the sites Chrome was allowed on |
| `ocr.js`, `ocr/offscreen.*` | Reads subtitles from the video picture: the strip's text pixels in the page, Tesseract in an offscreen document |
| `sites/<site>/inject.js` | Page script that reads the site's own subtitle data |
| `sites/common/duck.js` | Lowers the video volume while a line is read aloud |
| `sites/common/subtext.js` | Shared subtitle text rules: language codes, WebVTT/SRT and ASS readers, ruby and line joining |
| `content.js` / `content.css` | Overlay, cue engine, drag and resize, player button and menu |
| `background.js` | Service worker: translation, voices, dictionary lookups |
| `pinyin.js`, `translit.js`, `zhdict.js` | Word readings (pinyin and romanization of other scripts) and the word card |
| `subparse.js` | Opens your own SRT, WebVTT and ASS/SSA files |
| `tools/test-*.js` | Checks for pinyin, romanization, the subtitle readers, the picture reader and the optional sites (`node tools/test-parsers.js`, `node tools/test-ocr.js`, `node tools/test-sites.js`), run in CI |
| `popup.*`, `options.*` | Popup and settings page |
| `providers.js` | Translation and voice providers |
| `_locales/` | Interface text in 44 languages |
| `tools/build-zhdict.py` | Rebuilds the dictionary shards in `vendor/zhdict/` |

Bug reports and ideas: [open an issue](https://github.com/onyxtide/Subtwin/issues).

## 🩷 Support Subtwin

Subtwin is free and stays free, with no ads and no account. If it helps you learn, you can support its development with a small donation: [Ko-fi](https://ko-fi.com/mariokade) or [PayPal](https://www.paypal.com/donate/?hosted_button_id=WET87U6YLULZG). A [review in the Chrome Web Store](https://chromewebstore.google.com/detail/subtwin-dual-subtitles-fo/pbgldknkmfeajmkpiciobbjaokcieamd/reviews) helps just as much.

## 🙏 Credits

- [Dual Subtitles for YouTube](https://github.com/Gythiro/yt-dual-subs) by Gythiro, the MIT-licensed project Subtwin grew from. The overlay, the YouTube support and much of the settings UI started there.
- [pinyin-pro](https://github.com/zh-lx/pinyin-pro) by zh-lx (MIT) for pinyin.
- [CC-CEDICT](https://cc-cedict.org/wiki/) by MDBG and contributors (CC BY-SA 4.0) for the word senses.
- [Inter](https://rsms.me/inter/) by Rasmus Andersson (SIL Open Font License 1.1) for the interface font, bundled in `fonts/ui/`.
- [Make Me a Hanzi](https://github.com/skishore/makemeahanzi) by Shaunak Kishore (LGPL 3.0+, with Unicode Unihan data) for character components and etymology.
- [Wiktionary](https://en.wiktionary.org/) contributors (CC BY-SA 4.0) for word etymology, fetched when a word card is saved.
- [KANJIDIC2](https://www.edrdg.org/wiki/index.php/KANJIDIC_Project) by the Electronic Dictionary Research and Development Group (CC BY-SA 4.0), through [kanjiapi.dev](https://kanjiapi.dev/), for kanji readings and meanings.
- [Tatoeba](https://tatoeba.org/) contributors (CC BY 2.0 FR) for example sentences.
- [Tesseract.js](https://github.com/naptha/tesseract.js) and [Tesseract](https://github.com/tesseract-ocr/tesseract) (Apache 2.0) for reading subtitles from the picture, bundled in `vendor/tesseract/`; language models from [tessdata](https://github.com/tesseract-ocr/tessdata_best) are downloaded when first used.
- [Complete HSK Vocabulary](https://github.com/drkameleon/complete-hsk-vocabulary) by Yanis Zafirópulos (MIT) for HSK 3.0 word levels, bundled in `vendor/hsk/`.

## 📜 License

Subtwin's own code is under [MITNC-1.0](LICENSE). The parts that come from Gythiro's project stay under its [MIT License](LICENSES/MIT-Gythiro.txt). The dictionary data in `vendor/zhdict/` keeps its own licenses (CC BY-SA 4.0 and LGPL 3.0+); see [vendor/zhdict/README.md](vendor/zhdict/README.md). Tesseract.js in `vendor/tesseract/` is under the Apache License 2.0.

---

<sub>YouTube is a trademark of Google LLC, Netflix is a trademark of Netflix, Inc., Crunchyroll is a trademark of Crunchyroll, LLC, Prime Video is a trademark of Amazon.com, Inc., Disney+ is a trademark of Disney Enterprises, Inc., Vimeo is a trademark of Vimeo.com, Inc., bilibili is a trademark of Shanghai Kuanyu Digital Technology Co., Ltd., and Instagram and Facebook are trademarks of Meta Platforms, Inc. HBO Max, MUBI, Cinobo, MasterClass and X are trademarks of their owners. The names are used only to say which sites Subtwin works with. Subtwin is not affiliated with, endorsed by or sponsored by any of them.</sub>
