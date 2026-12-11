# Subtwin for Android (probe)

First step of the Android app: a small test build that answers one question.
Can an accessibility service read the subtitles that the Netflix, Crunchyroll
and YouTube apps draw over their video?

- `ProbeService` logs every new piece of on-screen text inside those three apps
  (and only those), marks the ones that look like subtitles (`SUB?` by view id or
  class, `low` by position), and shows the latest one in a bar at the top.
- `SHOT` on the bar tests screenshots: lit-pixel share of the screen, and on
  Android 14+ whether the app window is `FLAG_SECURE`. This tells us whether OCR
  could be a fallback.
- `TREE` dumps the accessibility tree of the player, to find the subtitle view.
- The log stays on the phone until you press Share or Save to Downloads.

## Build

Needs JDK 17+ and the Android SDK (platform 35, build-tools 35).

```
cd android
echo "sdk.dir=/path/to/android-sdk" > local.properties
./gradlew assembleRelease
```

The APK is `app/build/outputs/apk/release/app-release.apk`, signed with the
debug key (sideload only).
