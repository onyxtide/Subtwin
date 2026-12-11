<div align="center">

<img src="icons/icon128.png" width="110" alt="Subtwin icon: a speech bubble with two subtitle lines">

# Subtwin

**Learn languages with dual subtitles: the line you are learning and your own language, together on screen.**

YouTube · Netflix · Crunchyroll · pinyin · word cards · Spoken Captions · your own AI providers

[简体中文](README.zh-CN.md)

</div>

> [!NOTE]
> Subtwin is in early development (version 1.0.0) and is not on the Chrome Web Store yet. It started as a fork of [Dual Subtitles for YouTube](https://github.com/Gythiro/yt-dual-subs) by Gythiro (MIT License) and is now an independent project. It is not affiliated with that extension, nor with YouTube, Netflix, Crunchyroll or Google.

## ✨ What it does

**Two lines, one layer.** The language you are learning sits on top, your own language below. The site's own subtitles are hidden so nothing overlaps, and lines change with whole sentences rather than word by word.

**For learners**
- **Learning language + My language.** Pick the language you study and the language you read. If a show only has subtitles in a third language (say English while you learn Chinese), Subtwin translates that line into both, so you still see Chinese on top and your language below.
- **Pinyin only where you need it.** Chinese lines show pinyin over the words you don't know yet. Click a word to mark it as known and its pinyin goes away.
- **Your known words.** The list lives in Settings, where you can edit it and export it to CSV or Anki.
- **Word card on hover.** Hover a Chinese word to see its reading in this sentence, a translation into your language, dictionary senses with measure words, and each character with its components and a memory hint.
- **Spoken Captions, at the video's speed.** Lines can be spoken in the learning language or in yours. The voice follows the player's speed (0.25x to 4x), so slow-motion practice stays in sync.

**Bring your own AI**
- **Translation**: free by default (the site's own track or Google Translate), or your own key for DeepSeek, OpenAI, Gemini, Claude, Grok, Kimi, GLM, Qwen, Doubao, SiliconFlow, OpenRouter or DeepL. Local models through Ollama or any OpenAI-compatible endpoint also work.
- **Voices**: your browser's own voices with no key, or OpenAI, Google Cloud, Qwen-TTS, ElevenLabs, Azure Speech or a custom endpoint.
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
- **Gear icon** in the popup: the full settings page (languages, translation service, Spoken Captions, known words, fonts, about).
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
| `pinyin.js`, `zhdict.js` | Pinyin and the Chinese word card |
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
- [Make Me a Hanzi](https://github.com/skishore/makemeahanzi) by Shaunak Kishore (LGPL 3.0+, with Unicode Unihan data) for character components and etymology.

## 📜 License

Subtwin's code is under the [MIT License](LICENSE), which keeps the original copyright notice of Gythiro's project next to ours. The dictionary data in `vendor/zhdict/` keeps its own licenses (CC BY-SA 4.0 and LGPL 3.0+); see [vendor/zhdict/README.md](vendor/zhdict/README.md).

---

<sub>YouTube is a trademark of Google LLC, Netflix is a trademark of Netflix, Inc., and Crunchyroll is a trademark of Crunchyroll, LLC. The names are used only to say which sites Subtwin works with. Subtwin is not affiliated with, endorsed by or sponsored by any of them.</sub>
