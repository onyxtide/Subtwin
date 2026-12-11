<div align="center">

<img src="icons/icon128.png" width="110" alt="Subtwin icon: a speech bubble with two subtitle lines">

# Subtwin

**Learn languages with dual subtitles: the line you are learning and your own language, together on screen.**

YouTube · Netflix · Crunchyroll · word cards in any language · Word Hovering · Spoken Captions · your own AI providers

[简体中文](README.zh-CN.md)

</div>

> [!NOTE]
> Subtwin is in early development (version 1.5.0) and is not on the Chrome Web Store yet. It started as a fork of [Dual Subtitles for YouTube](https://github.com/Gythiro/yt-dual-subs) by Gythiro (MIT License) and is now an independent project. It is not affiliated with that extension, nor with YouTube, Netflix, Crunchyroll or Google.

## 🆕 New in 1.5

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

## ✨ What it does

**Two lines, one layer.** The language you are learning sits on top, your own language below. The site's own subtitles are hidden so nothing overlaps, and lines change with whole sentences rather than word by word.

**For learners**
- **Learning language + My language.** Pick the language you study and the language you read. If a show only has subtitles in a third language (say English while you learn Chinese), Subtwin translates that line into both, so you still see Chinese on top and your language below.
- **Readings only where you need them.** Lines show a reading over the words you don't know yet: pinyin for Chinese, romaji for Japanese, romanization for Korean, and Latin letters for Russian, Greek, Hindi, Arabic, Hebrew, Thai and many more. Click a word to mark it as known and its reading goes away.
- **Word card on hover.** Hover a word to see its reading, a translation into your language and dictionary senses. Chinese words also get measure words and each character with its components and a memory hint.
- **Hear the word.** Each word can be said aloud on hover, with its own voice, or stay silent. Settings live in the Word Hovering tab.
- **Word Thesaurus.** Your *Known* and *To study* words in one place, with readings and meanings, to edit, listen to and export to CSV or Anki.
- **Language pairs.** Save the pairs you study (say Chinese → Greek and Spanish → Greek) and switch with one click.
- **Spoken Captions, at the video's speed.** Lines can be spoken in the learning language or in yours. The voice follows the player's speed (0.25x to 4x), so slow-motion practice stays in sync.

**Bring your own AI**
- **Translation**: free by default (the site's own track or Google Translate), or your own key for DeepSeek, OpenAI, Gemini, Claude, Grok, Kimi, GLM, Qwen, Doubao, SiliconFlow, OpenRouter or DeepL. Local models through Ollama or any OpenAI-compatible endpoint also work.
- **Voices**: your browser's own voices with no key, or Gemini TTS, Google Cloud, Azure Speech (with MAI-Voice), OpenAI, ElevenLabs, Speechify, Fish Audio, Soniox, Qwen-TTS or a custom endpoint. Spoken Captions and word hovering can use different voices. See [docs/providers.md](docs/providers.md).
- Switch provider any time. Keys stay on your computer (see [Privacy](#-privacy)).

**Everywhere you watch**
- **YouTube, Netflix and Crunchyroll**, each with an on/off button in the player and a small menu for quick settings.
- **Your own subtitle files** (SRT, WebVTT, ASS/SSA) for episodes or dubs that come without subtitles, with a timing shift of ±0.5 s per click.
- **Move and resize** the subtitle box by dragging it or its edges; it works in fullscreen too.
- **Styling per line**: font, size, colours, outline, spacing and order, with a live preview.
- **44 interface languages** and several colour themes.

## 🚀 Install (developer mode)

Subtwin is not on the Chrome Web Store yet, so for now you load it yourself:

1. Download this repository (green **Code** button → **Download ZIP**) and unzip it, or `git clone` it.
1. Open `chrome://extensions` and turn on **Developer mode** (top right).
1. Click **Load unpacked** and select the folder that has `manifest.json` directly inside it.
1. Open a video on YouTube, Netflix or Crunchyroll and turn on subtitles.

It works in Chrome, Edge and other Chromium browsers, version 111 or later.

## ⚙️ Using it

- **Toolbar icon**: the popup with languages, translation engine, layout and per-line styling.
- **Gear icon** in the popup: the full settings page (languages, translation service, Word Hovering, Word Thesaurus, Spoken Captions, fonts, about).
- **Player button**: turns Subtwin on or off. The arrow next to it opens the quick menu (Spoken Captions, load a subtitle file, where the subtitles come from).
- **Drag** the subtitle box to move it, drag its edges to resize it, and double-click the handle to reset it.

## 🔒 Privacy

No analytics, no tracking, no accounts and no server of ours. Subtitle text leaves your browser only for the services you choose: the translation service, and only if you turn them on, the voice service and the provider you ask for a summary. Settings live in `chrome.storage.sync`. API keys and your known-words list stay in `chrome.storage.local` on your computer and are never synced. Full policy: [PRIVACY.md](PRIVACY.md) (also at [subtwin.stream/privacy](https://subtwin.stream/privacy)). Website: [subtwin.stream](https://subtwin.stream). Bugs and feedback: bugs@subtwin.stream.

## 🛠 Development

Plain JavaScript and CSS, with no build step.

| Path | Role |
|---|---|
| `sites/<site>/site.js` | Site adapter for YouTube, Netflix and Crunchyroll: finds the player and the subtitle tracks |
| `sites/<site>/inject.js` | Page script that reads the site's own subtitle data |
| `sites/common/duck.js` | Lowers the video volume while a line is read aloud |
| `content.js` / `content.css` | Overlay, cue engine, drag and resize, player button and menu |
| `background.js` | Service worker: translation, voices, dictionary lookups |
| `pinyin.js`, `translit.js`, `zhdict.js` | Word readings (pinyin and romanization of other scripts) and the word card |
| `subparse.js` | Parser for SRT, WebVTT and ASS/SSA files |
| `popup.*`, `options.*` | Popup and settings page |
| `providers.js` | Translation and voice providers |
| `_locales/` | Interface text in 44 languages |
| `tools/build-zhdict.py` | Rebuilds the dictionary shards in `vendor/zhdict/` |

Bug reports and ideas: [open an issue](https://github.com/onyxtide/Subtwin/issues).

## 🙏 Credits

- [Dual Subtitles for YouTube](https://github.com/Gythiro/yt-dual-subs) by Gythiro, the MIT-licensed project Subtwin grew from. The overlay, the YouTube support and much of the settings UI started there.
- [pinyin-pro](https://github.com/zh-lx/pinyin-pro) by zh-lx (MIT) for pinyin.
- [CC-CEDICT](https://cc-cedict.org/wiki/) by MDBG and contributors (CC BY-SA 4.0) for the word senses.
- [Inter](https://rsms.me/inter/) by Rasmus Andersson (SIL Open Font License 1.1) for the interface font, bundled in `fonts/ui/`.
- [Make Me a Hanzi](https://github.com/skishore/makemeahanzi) by Shaunak Kishore (LGPL 3.0+, with Unicode Unihan data) for character components and etymology.

## 📜 License

Subtwin's code is under the [MIT License](LICENSE), which keeps the original copyright notice of Gythiro's project next to ours. The dictionary data in `vendor/zhdict/` keeps its own licenses (CC BY-SA 4.0 and LGPL 3.0+); see [vendor/zhdict/README.md](vendor/zhdict/README.md).

---

<sub>YouTube is a trademark of Google LLC, Netflix is a trademark of Netflix, Inc., and Crunchyroll is a trademark of Crunchyroll, LLC. The names are used only to say which sites Subtwin works with. Subtwin is not affiliated with, endorsed by or sponsored by any of them.</sub>
