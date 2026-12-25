# Subtwin for Android

Dual subtitles on the phone, over the YouTube, Netflix, Crunchyroll, Prime Video,
Disney+, HBO Max, MUBI, Cinobo, MasterClass, Vimeo and bilibili apps, and, once you
turn them on, over full-screen videos in Instagram, Facebook and X.
Android cannot run browser extensions where Netflix plays, so this is a native
app built around an accessibility service.

## How it reads subtitles

| App | How |
| --- | --- |
| YouTube | The caption text is in the accessibility tree (`subtitle_window_identifier`). |
| Netflix | The text is drawn, not exposed. Subtwin takes a screenshot of the display (Netflix blacks out only the video, the subtitle stays visible) and reads it with ML Kit OCR on the phone. |
| Crunchyroll | Same: screenshot of the `exo_subtitles` area and on-device OCR. |
| Prime Video, Disney+, HBO Max, MUBI, Cinobo, MasterClass, Vimeo, bilibili | Same OCR, untested so far: the player's subtitle view when the app has one, else the lower part of the screen while the phone is sideways (fullscreen video). On a tablet, which is sideways in the menus too, something must also be playing sound. Only lines near the middle count, so bilibili's flying comments are skipped. |
| Instagram, Facebook, X | Off until turned on (Start > Apps); until then Android does not even send Subtwin their events. Same OCR, untested so far, and only while a video fills the screen: Instagram's Reels viewer, X's full-screen player, Facebook's full-screen player or a video sideways. Not while a text field has the cursor, nor over a list of comments or messages that the app names as one (Facebook hides those names). Upright, the middle of the screen is read, where clips put their words. |

The list of apps and the rules for "a video is playing" are in `Apps.kt`, with unit
tests. When Subtwin finds no player in one of the newer apps, Share diagnostics
includes the names of that screen's views (never their text), which is what a rule
for it needs.

OCR runs while the player is on screen, off the main thread, and needs Android 11
or newer: about twice a second on Android 14 and newer, once a second before
(Android limits accessibility screenshots). Once it has found a subtitle it reads
only a thin strip around it, which is faster, and goes back to the whole area
when the strip stays empty. Text the app itself shows (buttons, menus, titles,
episode lists) is in its accessibility tree, so OCR'd text sitting on it is
dropped. The panel, the word card and the status bar (clock, battery) are blacked
out of the screenshot before OCR, so they are never read, and only lines near the
middle that look like words count (no age rating, no clock). While Netflix or
Crunchyroll show their player controls or menus, OCR waits and the line on screen
stays. Only the subtitle area is copied out of the screenshot (on the GPU, since
0.9.1), lines are put in reading order, the thin strip reads the whole area again
every eighth frame (so a two-line subtitle after a one-line one is read whole), and
a fuller read of a line that was fading in replaces the half-formed first one. An
app that blocks screenshots gets one notice and is asked again only every 30
seconds. A line that differs from the last one by an OCR slip (one character, or
满/滿) is not translated again, and a translation that is no longer needed is
cancelled the moment the next subtitle arrives. The panel cannot sit on the subtitles
(OCR could not see them under it): dropped there, it slides just above them.
When the subtitle is already in the language you learn, it shows at once and
your language follows when the translation arrives. The OCR model follows
the language you learn: Chinese (also reads Latin script), Japanese, Korean or
Devanagari (the last three download through Google Play services on first use).
Screenshots leave the phone only with the AI reader (below), which you pick yourself. Text typed into edit or password fields is
never read.

A grey status line on the panel (Settings > Start > Diagnostics, off by default
since 0.6.1) says what Subtwin sees: the app, whether it found the player,
the screenshot and the OCR result. Share diagnostics sends the recent log and,
when the app crashed, where. Nothing is sent by itself.

## What it does

- A panel over the video with the line in the language you learn and the line
  in your language. Over each word: pinyin for Chinese (optionally in tone
  colours, on the pinyin or on the characters too), and an offline reading for
  Korean, Japanese kana, Cyrillic, Greek, the Indian scripts, Georgian, Armenian,
  Amharic and vowelled Arabic or Hebrew (`Translit.kt`, a port of the
  extension's `translit.js`, checked against it by a unit test). Words it cannot
  read alone (Japanese kanji, Thai...) get Google's reading for the line. Drag it up or down; it remembers the place for
  upright and fullscreen (Reset panel position puts it back). Pinch it to make it
  bigger or smaller (text size and width together; also in Settings, where every
  size slider has a minus and a plus button). Both lines grow together. The background
  opacity is adjustable; below 60% the text gets a shadow. The panel shows only
  while a supported video app is in front: system windows such as the screenshot
  toolbar or the notification shade do not hide it.
- Language pairs, e.g. Chinese > Greek and Spanish > Greek. A fresh install starts
  with pairs into the phone's language. Tap the pair chip on the panel to switch,
  or let the subtitles pick the pair whose learning language they are in.
- Subtitles in neither of your languages (only English while you learn
  Chinese): your line is a second translation of them, or, with the switch in
  Languages or the box on the panel off, the subtitle text itself (one
  translation instead of two, cheaper and faster with a paid AI model). The box
  shows on the panel only when this happens. With both translations on, the panel
  says once per app and evening that each line is translated twice and that a paid
  AI provider may charge double.
- Subtitles in your own language: your line is there at once, and the language you
  learn comes above it when its translation arrives.
- No subtitle for 15 seconds while a video plays: the panel says to turn
  subtitles on in the video app (CC in YouTube), since Subtwin reads them from
  the screen and cannot add them. Not while the video is paused, and only after
  two and a half quiet minutes once subtitles have been read. For a live YouTube
  video (its time bar shows the Live label) the panel says after 5 seconds that live
  subtitles are not supported.
- A line stays 2 seconds after its subtitle ends (off, 5 seconds or until the
  next line, Start tab), so a short one can still be read. The voice finishes
  the line it is reading.
- Short lines ("Vale, vamos") are taken for the language the video's other lines
  are in, since two words are too little to tell a language by.
- Line style (Start tab): presets (Default, Cinema, High contrast, Warm), a
  colour for each line, a dark outline, your language above or below, and the
  font. Long press the panel to copy both lines.
- Pause the video while a word card is open, or after each line for
  shadowing (both through the video app's own play and pause, like headphone
  buttons). Subtwin can be turned off for single apps.
- Lines chip: the last 40 lines, so a word that went by too fast can still be
  tapped, with a play button for each line. Settings and Turn off are in the same
  window, and Android's quick settings can have a Subtwin button (Start tab,
  Android 13+; on older phones through the quick settings editor). The three chips
  can be hidden until the panel is tapped. Active recall (optional): your language stays hidden as a "tap to
  show" pill until you tap it.
- Tap a word: word card with pinyin, HSK 3.0 level, dictionary gloss
  (CC-CEDICT), translation, Listen, Known, Save and Ask AI. Saved words still to
  study get a dotted gold underline wherever they come back. Chinese words also
  show each character with its pinyin and meaning, and the parts it is built
  from (which part gives the meaning and which the sound, or how it came to be;
  Make Me a Hanzi data in `assets/zh_chars.tsv`, built by
  `tools/build-zhchars.py`). An example sentence comes from Tatoeba. With "Use
  my AI model for word cards" on (Translation tab), your AI model gives the
  reading, meanings, an example and where the word comes from instead, and the
  free sources stand in when it fails.
- Phrase lookup: press a word and slide sideways to the last word of a phrase;
  the card is for the whole phrase. Japanese verbs and adjectives stay one word
  with their kana ending (食べ, 読んで), as in the extension.
- Known words hide their pinyin (optional). Words tab: filter (Known, To study),
  search, listen, and CSV export to a file you pick (UTF-8 with BOM, so Excel
  shows every script) or a deck for Anki. Each saved word keeps the sentence it
  came from and its translation. Tap a word to correct its reading or meaning.
  Back up and Restore use the same file as the
  extension's Settings > About, so the word lists move between Chrome and the
  phone; restoring only adds words. The backup also carries the settings (the
  ones the extension shares under its own names, the phone's own apart; never
  keys). Add a word by hand, or select several to mark or remove; Clear this
  list has a 5 second Undo.
- Spoken Captions: reads each line aloud, following the video speed (or a fixed
  speed), and turns the video down while it speaks (Android audio ducking, can
  be switched off). Voices: the phone's own (free), OpenAI-compatible server,
  Gemini TTS, OpenAI TTS, Google Cloud TTS (Chirp 3 HD), Azure Speech, Grok Voice,
  ElevenLabs, Speechify, Fish Audio, Soniox, Alibaba Qwen-TTS, with a tappable
  list of suggested voices. Words (tapped words, the word list) can have a voice
  of their own. When a
  cloud voice fails, the phone's own voice reads instead and the cloud voice is
  tried again after a minute (longer if it keeps failing); the setting stays.
- The app speaks the extension's 44 languages. English and Greek are written by
  hand; Spanish, French, German, Italian, Portuguese, Russian, Turkish, Japanese,
  Korean and Simplified Chinese were written for the app; the other 32 (0.9.0)
  are a first pass by machine translation, to be improved. Strings other than
  English and Greek are built from `i18n/<lang>.txt` by `i18n/gen.py`.
- Skins: the extension's six (Default, Neon Terminal, Ember, Mocha, Ink, Dusk)
  for the app's own screens (About tab). The choice travels in the backup.
- Reading from the picture (Start tab): the built-in reader (offline, free) or
  your own AI model, which reads any script (Greek, Cyrillic, Arabic, Thai...)
  and is asked only when the bright text in the subtitle strip changes, at most
  every 1.5 seconds. Bright scenes (sky, snow) are not taken for text, and the
  picture sent is at most 1024 pixels wide. When the built-in reader cannot read
  the language you learn or your own, the settings say so, and so does the panel when
  several lines in a row come out as nonsense. The built-in reader's letters can be set by hand. The read
  area can be set by hand for each app (play a video, Lines, Read area): drag the
  box onto the subtitles and its edges to fit; Automatic goes back.
- Translation: free Google by default. When Google answers "too many requests",
  the phone's offline translator (ML Kit) stands in; its languages download once
  on Wi-Fi. It can also be picked as the main translator, and it steps in when your
  own engine or the network fails; Google does too only if you allow it
  (Translation tab), and never for a model on your own computer. Or your own key for Gemini, Claude,
  OpenAI, Groq, Mistral, DeepL, OpenRouter, Grok, Qwen, DeepSeek, GLM, Kimi,
  Doubao, SiliconFlow, or any OpenAI-compatible server (local AI), with Load
  models (the list is kept until the key or the server changes, as is ElevenLabs'
  list of voices) and a China / Global switch where a provider has both. xAI, Gemini
  and OpenAI need their key only once for translation and voice. A separate AI
  model can be picked for word cards. Keys stay in the app's private storage.
  Models that think before they answer are asked to think as little as they can
  (`Thinking.kt`: reasoning effort or the provider's own switch, for OpenAI, Gemini,
  Grok, DeepSeek, Kimi, GLM, Qwen, Doubao, SiliconFlow and OpenRouter), and a field a
  server refuses is stepped down or dropped and remembered for that model.
  An answer in the wrong language (another script, the line given back, or English
  or the line's own language according to the phone's language reader) is asked for
  once more in stronger words; after that the line counts as failed, and the
  stand-in translator takes it.
  As in extension 1.8.5, the own-key engines (AI models, DeepL) also get the
  up to three lines before, with the translations they got in the same
  language, so pronouns, formality and names stay consistent (nothing after a
  20 s pause; nothing for the free engine). The AI prompt knows automatic
  captions (thinking sounds, mishearings) and keeps quotation marks. On YouTube
  "mm" becomes "hmm" (not millimetres) and a line that is only a hesitation is
  not translated. Plain `http://` addresses work only for a server on the
  phone or the home network; anything else needs `https://`.

- Start tab: a status card, then sections that open and close. Line style and Size
  and place show a preview of the panel, drawn by the panel's own code.
- Support tab, with a pixel heart (also in the header): Ko-fi and PayPal in the
  sideload build, a rating and sharing in the Google Play build.
- About tab: website, privacy policy, Chrome extension, source, feedback by
  email.

## Modules

- `app`: Subtwin (`app.subtwin`).
- `probe`: the test build used to find out how each app shows its subtitles
  (`app.subtwin.probe`). Kept for checking new app versions.

The pinyin dictionary `app/src/main/assets/zh_words.tsv` is generated from
`vendor/zhdict` by `tools/build-android-pinyin.py` (CC-CEDICT, CC BY-SA 4.0).

## Build

Needs JDK 17+ and the Android SDK (platform 36).

```
cd android
echo "sdk.dir=/path/to/android-sdk" > local.properties
# Sideload APK (signed with the debug key when no release keystore is configured):
./gradlew :app:assembleSideloadRelease
# Google Play App Bundle (.aab):
./gradlew :app:bundlePlayRelease
```

For Google Play uploads, create a release upload keystore (kept outside git) and
add `android/keystore.properties` (gitignored) with `storeFile`, `storePassword`,
`keyAlias` and `keyPassword`, or pass `SUBTWIN_KEYSTORE`, `SUBTWIN_STORE_PASS`,
`SUBTWIN_KEY_ALIAS` and `SUBTWIN_KEY_PASS` via environment variables.

The Support tab of the `play` flavor has no PayPal/Ko-fi links, to comply with Google
Play's Payments Policy; it asks for a rating or a share. The `sideload` flavor has them. Only arm64 phones are built
for, to keep it small. For an emulator on a PC add `-PtestAbi=x86_64`.

## Install

1. Install from Google Play, or sideload the APK.
2. Sideload on Android 13+: Settings > Apps > Subtwin > the three-dot menu > Allow
   restricted settings (not needed for Google Play installs).
3. Open Subtwin, review and agree to the Accessibility disclosure, then turn on
   Subtwin in Settings > Accessibility > Installed apps > Subtwin.
