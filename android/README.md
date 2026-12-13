# Subtwin for Android

Dual subtitles on the phone, over the Netflix, Crunchyroll and YouTube apps.
Android cannot run browser extensions where Netflix plays, so this is a native
app built around an accessibility service.

## How it reads subtitles

| App | How |
| --- | --- |
| YouTube | The caption text is in the accessibility tree (`subtitle_window_identifier`). |
| Netflix | The text is drawn, not exposed. Subtwin takes a screenshot of the display (Netflix blacks out only the video, the subtitle stays visible) and reads it with ML Kit OCR on the phone. |
| Crunchyroll | Same: screenshot of the `exo_subtitles` area and on-device OCR. |

OCR runs about once a second while the player is on screen (Android limits
accessibility screenshots), off the main thread, and needs Android 11 or newer.
While the player's buttons show, text on them is dropped. The OCR model follows
the language you learn: Chinese (also reads Latin script), Japanese, Korean or
Devanagari (the last three download through Google Play services on first use).
Screenshots never leave the phone. Text typed into edit or password fields is
never read.

A grey status line on the panel (Settings > Start > Diagnostics, on by default
in test builds) says what Subtwin sees: the app, whether it found the player,
the screenshot and the OCR result. Share diagnostics sends the recent log.

## What it does

- A panel over the video with the line in the language you learn (with pinyin
  above each Chinese word, or a romanization line for other non-Latin scripts)
  and the line in your language. Drag it up or down; it remembers the place for
  upright and fullscreen (Reset panel position puts it back). The background
  opacity is adjustable; below 60% the text gets a shadow.
- Language pairs, e.g. Chinese > Greek and Spanish > Greek. A fresh install starts
  with pairs into the phone's language. Tap the pair chip on the panel to switch.
- Tap a word: word card with pinyin, dictionary gloss (CC-CEDICT), translation,
  Listen, Known, Save and Ask AI.
- Known words hide their pinyin (optional). Words tab: filter (Known, To study),
  search, listen, and CSV export to a file you pick (UTF-8 with BOM, so Excel
  shows every script). Each saved word keeps the sentence it came from and its
  translation.
- Spoken Captions: reads each line aloud, following the video speed (or a fixed
  speed), and turns the video down while it speaks (Android audio ducking, can
  be switched off). Voices: the phone's own (free), OpenAI-compatible server,
  Gemini TTS, OpenAI TTS, ElevenLabs.
- Translation: free Google by default. When Google answers "too many requests",
  the phone's offline translator (ML Kit) stands in; its languages download once
  on Wi-Fi. It can also be picked as the main translator. Or your own key for Gemini, Claude,
  OpenAI, Groq, Mistral, DeepL, OpenRouter, Grok, Qwen, DeepSeek, GLM, Kimi,
  Doubao, SiliconFlow, or any OpenAI-compatible server (local AI), with Load
  models and a China / Global switch where a provider has both. A separate AI
  model can be picked for word cards. Keys stay in the app's private storage.

## Modules

- `app`: Subtwin (`app.subtwin`).
- `probe`: the test build used to find out how each app shows its subtitles
  (`app.subtwin.probe`). Kept for checking new app versions.

The pinyin dictionary `app/src/main/assets/zh_words.tsv` is generated from
`vendor/zhdict` by `tools/build-android-pinyin.py` (CC-CEDICT, CC BY-SA 4.0).

## Build

Needs JDK 17+ and the Android SDK (platform 35, build-tools 35).

```
cd android
echo "sdk.dir=/path/to/android-sdk" > local.properties
./gradlew :app:assembleRelease
```

The APK is `app/build/outputs/apk/release/app-release.apk`, signed with the
debug key (sideload only). Only arm64 phones are built for, to keep it small.

## Install

1. Install the APK.
2. Android 13+: Settings > Apps > Subtwin > the three-dot menu > Allow
   restricted settings (needed for sideloaded accessibility apps).
3. Settings > Accessibility > Installed apps > Subtwin > On.
