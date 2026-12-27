// content.js: isolated world.
// Renders YouTube bilingual subtitles as a single non-overlapping layer.
//
// Two paths:
//   (A) CUE MODE: inject.js (MAIN world) captures the player's pot-bearing
//       timedtext URL, fetches json3 cues (+ optional tlang translation aligned
//       cue-for-cue), and posts them here. We drive an overlay off currentTime,
//       switching PER-SENTENCE (no per-word jitter).
//   (B) FALLBACK: if no cues arrive (nocues), fall back to v1 rendered-scrape:
//       poll .ytp-caption-segment every 200ms, debounce gtx translate.
(() => {
  "use strict";
  // The site adapter (sites/<site>/site.js), loaded just before this file.
  const SITE = globalThis.DS_SITE;

  // ---- guard against double injection (mirror inject.js) -------------------
  // In normal MV3 operation this runs once per document, but an extension
  // reload (or a future move to programmatic injection) could re-run it; the
  // guard prevents accumulating listeners / cue loops / duplicate overlays.
  if (window.__ytdsContentLoaded) return;
  window.__ytdsContentLoaded = true;

  // ---- i18n ----------------------------------------------------------------
  // Safe wrapper around chrome.i18n.getMessage: returns the localized string,
  // or the supplied fallback if i18n is unavailable / the key is missing, so
  // nothing breaks if a message is absent.
  // The interface-language override. chrome.i18n answers in the browser's
  // language; a reader who chose German on an English Chrome had German
  // menus in the popup and English ones in the player (twenty-three
  // strings: the corner menu, the whole summary panel, the handle and
  // toggle titles, the dub toast). The chosen table comes from the worker:
  // a content script cannot fetch its own extension's files, and until it
  // arrives, or on "auto", lookups fall through to chrome.i18n as before.
  let uiTable = null;
  function uiSubst(entry, subs) {
    let msg = String(entry.message || "");
    // A single value is one substitution, not a list of its characters.
    if (subs != null && !Array.isArray(subs)) subs = [subs];
    // "$$" is a literal dollar sign in the messages format: set aside first,
    // so neither a placeholder nor a substituted value is affected.
    msg = msg.replace(/\$\$/g, "\u0000");
    const ph = entry.placeholders || {};
    for (const name of Object.keys(ph)) {
      const idx = parseInt(String(ph[name].content || "").slice(1), 10);
      const val = subs && subs[idx - 1] != null ? String(subs[idx - 1]) : "";
      // A function, so a "$" in the value (a title, a price) is not read as
      // a replacement pattern.
      msg = msg.replace(new RegExp("\\$" + name + "\\$", "gi"), () => val);
    }
    return msg.replace(/\u0000/g, "$");
  }
  function loadUiTable() {
    try {
      chrome.runtime.sendMessage({ type: "uiTable" }, (table) => {
        void chrome.runtime.lastError;
        uiTable = (table && typeof table === "object") ? table : null;
      });
    } catch (_e) { /* orphaned or not yet ready: keep chrome.i18n */ }
  }
  const t = (k, fb) => {
    if (uiTable && uiTable[k] && uiTable[k].message) return uiSubst(uiTable[k]);
    return (chrome.i18n && chrome.i18n.getMessage(k)) || fb;
  };

  // ---- shared settings model -----------------------------------------------
  // Agrees with popup.js DEFAULTS on every key both hold; the two are not the
  // same list (see the note there). ttsComplete lives here and not there.
  const DEFAULTS = {
    enabled: true,
    // Sites the reader switched off with the player button: { youtube: true }.
    // The popup's switch (enabled) is the master; this one is per site.
    siteOff: {},
    targetLang: "zh-CN",
    uiLocale: "auto",          // interface language (popup/options); the four
                               // strings this file shows follow the browser
                               // locale: accepted, see the design spec
    ttsEnabled: false,         // read the translation line aloud (needs a
                               // configured read-aloud provider; off by default)
    ttsVolume: 100,            // spoken line's own loudness, 0-100 (Audio.volume)
    ttsDuckPct: 25,            // original audio while a line speaks, as % of the
                               // user's own volume (inject.js ducks to this)
    // Steady cruise: backdoor keys: no UI, no locale strings; tuned by ear
    // from the console until the defaults settle. In a dense stretch speech
    // is floored at ttsCruiseRate and EVERY line ships a fit of
    // ttsCruiseVideo × the user's own rate, instead of per-line firefighting.
    ttsCruise: true,
    ttsCruiseRate: 1.25,
    ttsCruiseVideo: 0.85,
    // Read every line to its end, letting the picture sink as deep as the
    // line needs (floored at 25% of the user's own rate) instead of holding
    // the 0.76 floor and cutting the tail. Off by default: it trades speed
    // for completeness, and that is the listener's call (D114).
    ttsComplete: false,
    // The voice keeps the tempo of the picture: at 0.75x video a line is
    // spoken at 0.75x too (and at 1.5x, at 1.5x), and only goes faster when
    // the line needs it to fit. Off = the old rule, speech rests at 1x
    // whatever the video does. Pitch is preserved by the Audio element.
    ttsFollowSpeed: true,
    // Netflix / Crunchyroll: which of the site's own subtitle tracks to show
    // as the original line ("" = the audio language). Language code.
    learnLang: "",
    // Which line read-aloud speaks once a learning language is set: "learn"
    // (the line in the learning language) or "native" (the reader's own).
    ttsRead: "learn",
    // Subtitles in a THIRD language (neither the learning language nor the
    // reader's own, e.g. only English while learning Chinese): the second
    // line shows "native" = the reader's language, translated from the same
    // subtitle, or "original" = the subtitle text itself.
    thirdLine: "native",
    // Pinyin over Chinese lines: "unknown" = only words not marked as known
    // (marked with the Known button on the word card), "all", or "off".
    pinyinMode: "unknown",
    // Hovering a word of the learning language says it out loud: "browser" =
    // the browser's own voices (free, nothing leaves the machine), "voice" =
    // the Spoken Captions provider, "off" = silent.
    hoverSpeak: "browser",
    hoverSpeakMode: "browser",
    // Saved language pairs [{learn, native}] and whether a video in one of
    // their learning languages switches to that pair on its own.
    langPairs: [],
    pairAuto: true,
    // Readings and word cards from the reader's own AI model (the translation
    // provider) instead of the free endpoint. Off by default: it costs tokens.
    wordAi: false,
    engine: "auto",              // "auto" | "tlang" | "gtx" | "byo" (source of
                                 // truth since 3.4; "byo" = own key, since 3.6)
    backend: "tlang",            // legacy pre-3.4 key ("tlang" | "gtx"); kept as a
                                 // mirror so not-yet-updated devices on the same
                                 // sync profile still read a value they understand
    // BYO-key engine (3.6). The key itself lives in storage.local, never sync.
    byoProvider: "",             // providers.js id
    byoModel: "",                // empty = the provider's default model
    byoBaseUrl: "",              // custom provider only (https, validated)
    updateNotes: true,           // used by background.js only; listed so the
                                 // popup.js DEFAULTS contract stays in sync
    order: "orig-top",           // which line on top: "orig-top" | "trans-top"
    rowGap: 4,                   // px between the two lines
    autoSize: false,             // sizes follow the player: bigger in full screen
    position: "bottom",          // preset anchor: "top" | "center" | "bottom"
    posMode: "preset",           // "preset" | "custom" (custom set by dragging)
    // Let the pointer reach the two subtitle lines so their text can be
    // selected and copied (asked for by a reader collecting vocabulary,
    // 2026-08-24). OFF by default and that is deliberate: the overlay sits in
    // the click-to-pause hotspot at the bottom of the picture, and click-
    // through is a contract every viewer relies on. Most people never copy a
    // line; the ones who do turn this on once.
    selectText: false,
    // Study helpers (1.7): the video waits while a word card is open, and
    // the line in the reader's own language stays blurred until hovered.
    cardPause: false,
    blurNative: false,
    // Shadowing and study keys (1.7): pause at the end of every line, and
    // A / R / D for the previous line, the same line again and the next one.
    shadowPause: false,
    studyKeys: false,
    posXpct: 50,                 // % of player width  (overlay center x) when custom
    posYpct: 90,                 // % of player height (overlay center y) when custom
    // original line
    showOriginal: true,
    origFont: "system",
    origSize: 22,
    origColor: "#ffffff",
    origBg: "#080808",
    origBgOpacity: 0.6,
    origStroke: "#000000",
    origStrokeOpacity: 0,        // 0 => no outline
    // translation line
    showTranslation: true,
    transFont: "system",
    transSize: 24,
    transColor: "#ffe98a",
    transBg: "#080808",
    transBgOpacity: 0.6,
    transStroke: "#000000",
    transStrokeOpacity: 0,
    // Subtitles burned into the picture (OCR, ocr.js). Per site: on where
    // there is no subtitle track (bilibili is on from the start: most of its
    // uploads burn them in). ocrPrefer reads the picture even when there is
    // a track. ocrLang: a Tesseract model name, or "auto" (the learning
    // language). ocrEngine: "local" (built in, offline) or "ai" (the
    // reader's own model, which must accept images). ocrAreas: the read
    // area per site, fractions of the frame.
    ocrSites: { bilibili: true },
    ocrPrefer: false,
    ocrLang: "auto",
    ocrEngine: "local",
    ocrAreas: {}
  };

  // The stored font value -> font-family, through the one builder in fonts.js
  // (loaded before this file by the manifest). A "f:<id>" value is a font from
  // the reader's computer; the fifteen keys that shipped through 3.6 still map
  // to the stacks they always had. The builder quotes and escapes the name:
  // it is the only outside string this script ever writes into CSS.
  function fontStack(key) {
    const F = self.YTDS_FONTS;
    if (!F) return 'system-ui, -apple-system, "Segoe UI", sans-serif';
    let css = F.css(key);
    // An imported face is registered on this page under a name minted per
    // page (importAlias): the stored id is unique to this reader and would
    // otherwise sit in the page's inline style for any script to read.
    const id = F.isFont(key) ? F.idOf(key) : "";
    if (id && F.isImport(id)) {
      // Until the face is in (or when it never comes: deleted, or synced from
      // another computer), the stored id stays out of the page altogether.
      return importAlias.has(id) ? css.replace(F.quote(id), F.quote(importAlias.get(id))) : F.css("system");
    }
    return css;
  }
  const importAlias = new Map();

  // A font the reader imported is not on this computer as far as YouTube's
  // page knows: it exists only as a copy in the extension's storage, which
  // this script cannot open. Ask the worker for the bytes once and register
  // the face on this document; the lines that name it re-resolve on their
  // own. Until it arrives (or if it never does) the family falls through to
  // the system stack that "System default" uses.
  const importFontsAsked = new Set();
  function ensureImportFont(value) {
    const F = self.YTDS_FONTS;
    if (!F || !F.isFont(value)) return;
    const id = F.idOf(value);
    if (!F.isImport(id) || importFontsAsked.has(id)) return;
    importFontsAsked.add(id);
    extCall(() => chrome.runtime.sendMessage({ type: "fontBytes", id }, (r) => {
      if (chrome.runtime.lastError || !r || !r.ok || !r.b64) {
        // Ask again later only when it might work then (worker asleep, store
        // busy). A font that is not on this computer stays missing: asking on
        // every restyle would ship nothing, forever.
        const final = r && (r.why === "missing" || r.why === "notImport" || r.why === "sender");
        if (!final) importFontsAsked.delete(id);
        return;
      }
      try {
        // Handed to the browser as a data: URL: it decodes the base64 off
        // this thread, instead of a JS loop over up to 33 MB of text on the
        // player page's main thread. The family name is minted for this
        // page; the lines are restyled once it is in.
        const alias = "YTDS-F-" + Math.random().toString(36).slice(2, 10);
        const face = new FontFace(alias, "url(data:application/octet-stream;base64," + r.b64 + ")");
        face.load().then(() => {
          document.fonts.add(face);
          importAlias.set(id, alias);
          if (overlay) styleOverlay();
        }).catch(() => { /* the same bytes would fail again: stay on the system stack */ });
      } catch (_e) { /* likewise */ }
    }));
  }

  // ---- color helpers (tolerant of #rgb / #rrggbb) --------------------------
  function hexToRgb(hex) {
    let h = String(hex || "").trim().replace(/^#/, "");
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    if (h.length !== 6 || /[^0-9a-fA-F]/.test(h)) return { r: 0, g: 0, b: 0 };
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16)
    };
  }
  function rgba(hex, alpha) {
    const { r, g, b } = hexToRgb(hex);
    let a = Number(alpha);
    if (!isFinite(a)) a = 1;
    a = Math.max(0, Math.min(1, a));
    return `rgba(${r},${g},${b},${a})`;
  }
  // Build a multi-direction text-shadow "ring" to fake an outline. Falls back
  // to the soft drop-shadow when opacity is 0 (matches content.css default).
  function outlineShadow(strokeHex, strokeOpacity) {
    const a = Number(strokeOpacity);
    if (!isFinite(a) || a <= 0) return "0 1px 2px rgba(0,0,0,0.9)";
    const c = rgba(strokeHex, a);
    const o = 1.2; // px
    return [
      `-${o}px -${o}px 0 ${c}`,
      `0 -${o}px 0 ${c}`,
      `${o}px -${o}px 0 ${c}`,
      `${o}px 0 0 ${c}`,
      `${o}px ${o}px 0 ${c}`,
      `0 ${o}px 0 ${c}`,
      `-${o}px ${o}px 0 ${c}`,
      `-${o}px 0 0 ${c}`
    ].join(", ");
  }
  function clampPct(v) {
    let n = Number(v);
    if (!isFinite(n)) n = 50;
    return Math.max(2, Math.min(98, n));
  }
  // Same, but with limits measured from the box being placed, so the whole box
  // (plus the grip above it) stays inside the player. Falls back to clampPct's
  // fixed margin when the box has not been measured yet.
  function clampRange(v, lo, hi) {
    let n = Number(v);
    if (!isFinite(n)) n = 50;
    if (!(hi > lo)) return clampPct(n);
    return Math.max(lo, Math.min(hi, n));
  }
  // Vertical space the grip occupies above the subtitle box (top offset + its
  // own height); keep in step with .ytds-handle in content.css.
  const HANDLE_ROOM_PX = 60;

  let settings = { ...DEFAULTS };

  // overlay
  let overlay = null;
  let origEl = null;
  let transEl = null;
  let handleEl = null;

  // drag bookkeeping (listeners live on the handle, so they die with overlay)
  let dragging = false;
  let dragMoved = false;       // true once the pointer actually moved past threshold
  let dragGrabDx = 0;          // pointer-to-overlay-center offset captured on grab
  let dragGrabDy = 0;
  let dragStartX = 0;          // pointerdown coords (for movement-threshold check)
  let dragStartY = 0;
  let dragSaveTimer = null;
  const DRAG_THRESHOLD = 3;    // px the pointer must move before it counts as a drag
  // Resize: grips on the box's left/right edges and bottom-right corner scale
  // BOTH lines' font sizes by how far the edge moved, and save them once at
  // the end of the gesture (the same keys the popup's size slider writes).
  let resizing = null;         // { edge, x, y, w, h, orig, trans } while a grip is held
  const RESIZE_MIN_PX = 10;
  const RESIZE_MAX_PX = 96;

  // cue mode
  let cueList = null;        // [{start,dur,end,text,trans?}]
  let tcueList = null;       // aligned translation cues OR null (timestamp fallback)
  let cueAligned = null;     // boolean | null
  let cueVideoId = "";       // videoId the cues belong to
  let cueTimer = null;       // currentTime-driven loop
  let activeCueIdx = -1;     // index of currently shown cue
  let cueEpoch = 0;          // bumped each (re)start/teardown; invalidates in-flight gtx
  const transCache = new Map(); // key `${videoId} ${idx}` (per-cue) or `${videoId} g${gIdx}` (group)
  const transInflight = new Set(); // in-flight gtx dedupe: cue idx (number) or "g"+gIdx (string)
  const PREFETCH_AHEAD = 16;    // warm this many upcoming cues' gtx translations
  const ZERO_DUR_FLOOR_MS = 1000; // min visible window for a trailing zero-dur cue
  const ZERO_DUR_MAX_MS = 7000;   // longest a zero-dur cue holds before a gap

  // sentence groups: gtx "smart sentences" mode. ASR cues are time slices, not
  // sentences; translating them one by one is broken BY INPUT (word sense and
  // word order need the whole sentence). So when there is no tlang data at all
  // we rebuild sentences from the cues and translate those instead. Built only
  // in onCues when data.aligned == null; every consumer keys off cueToGroup.
  let sentGroups = null;        // [{startIdx,endIdx,text,start,end}] | null
  let cueToGroup = null;        // cue idx -> group idx | null (null = per-cue mode)
  // Sentence spans for READING ALOUD ONLY, built when YouTube supplies the
  // translation (tlang) and the track is the scrolling ASR kind. There the
  // captions arrive as running fragments and YouTube translates each fragment
  // on its own, so a cue's translation can be a single word: "from an"
  // becomes "从", and the voice reads one character, alone, as a sentence.
  // Grouping them for the VOICE fixes that without touching what is drawn:
  // the captions still pair fragment with fragment, as they must, because
  // that is what lines up with the original on screen.
  //
  // Deliberately NOT sentGroups: those also drive prefetch, export and the
  // gtx request path, all of which must keep working per-cue under tlang.
  let speechSpans = null;       // [{startIdx,endIdx}] | null
  let cueToSpan = null;         // cue idx -> span idx | null
  // The same idea for what is DRAWN, with tight limits. Painting the voice's
  // spans (up to 32 words) on the learning line put three sentences of
  // translation over one fragment of original on a fast YouTube talker, whose
  // auto-captions have no full stops and no pauses long enough to cut on.
  // These cut at a short sentence, three fragments, or a full stop in the
  // TRANSLATION (YouTube's Chinese has them where the English ASR has none).
  let displaySpans = null;      // [{startIdx,endIdx,text}] | null
  let cueToDisplaySpan = null;  // cue idx -> display span idx | null
  let activeGroupIdx = -1;      // group of the active cue (-1 when none/per-cue)
  let cueTrackKind = "";        // "asr" | "manual" | "": from inject's captured URL
  let cueSameLang = false;      // track already speaks the target language:
                                // nothing to translate, render single-line
  // The language the second line is translated INTO for the cues on screen,
  // as the page side decided it (forLang). With a learning language set it is
  // the learning language for a track in any other language, and the reader's
  // own language (targetLang) for a track already in the learning language,
  // so the language being learned is always one of the two lines.
  let cueTransLang = "";
  function effTransLang(trackL) {
    const learn = settings.learnLang;
    if (learn && trackL && !sameLangCode(trackL, learn)) return learn;
    return settings.targetLang;
  }
  function transLang() { return cueTransLang || effTransLang(trackLang()); }
  // "Is this the same language?" for the learning-language question: the two
  // Chinese scripts count as Chinese, and alias codes (iw/he, in/id, no/nb,
  // fil/tl, zh-Hant-TW style tags) match. One rule, shared with the site
  // adapters: sites/common/subtext.js.
  function sameLangCode(a, b) {
    return globalThis.__dsSubText.isLangOf(a, b);
  }
  // Read-aloud speaks the line in the chosen language: the learning language
  // (default) or the reader's own. When that line is the ORIGINAL subtitle
  // (the track is already in it) the original is what gets read.
  function ttsReadsOriginal() {
    if (!settings.learnLang) return false;     // as before: the translation
    if (cueSameLang) return true;              // one line, the original
    const transIsLearn = sameLangCode(transLang(), settings.learnLang);
    return settings.ttsRead === "native" ? transIsLearn : !transIsLearn;
  }
  function ttsLang() {
    if (!ttsReadsOriginal()) return transLang();
    if (thirdLangMode()) return settings.targetLang;
    const tl = trackLang();
    if (settings.learnLang && sameLangCode(tl, settings.learnLang)) return settings.learnLang;
    return tl || settings.targetLang;
  }
  let cueTrackId = "";          // normKey of the track the caches were filled
                                // for: a switch invalidates them
  let gtxNetFails = 0;          // consecutive network-dead gtx failures (group mode)
  let gtxFellBack = false;      // this video: auto engine fell back to tlang
  let tlangGated = false;       // worker says YouTube's translation endpoint is
                                // rate-limited: new videos go straight to gtx,
                                // no tlang request is even attempted
  let cueTlangStatus = 0;       // why THIS track has no whole-track translation
                                // (0 = it does / never asked, 429 = rate limit)
  let pendingTimer = null;      // delayed "…" placeholder for the active group
  const PAUSE_BREAK_MS = 600;   // word-level silence that ends a sentence
  // Rolling context for the own-key engines (see groupContext): how many
  // earlier sentences ride along, and the silence after which they stop.
  const CTX_LINES = 3, CTX_GAP_MS = 20000;
  const MAX_GROUP_WORDS = 32;   // sentence cap (space-separated word count)
  const MAX_GROUP_CHARS = 280;  // second cap: CJK sources (no spaces) + URL safety
  const PREFETCH_GROUPS = 8;    // deeper lookahead so translations land ahead of cues
  const GTX_FALLBACK_FAILS = 3; // network failures before auto falls back to tlang
  const PENDING_ELLIPSIS_MS = 400; // show "…" if the active group is still in flight
  const SENT_END_RE = /[.!?…。！？\u037e؟।]["'""''」』》】)）\]»]?\s*$/;
  // A full stop that ends a short form, not a sentence: "Dr." "e.g." "π.χ."
  const ABBREV_RE = /(?:^|[\s(])(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|Fig|e\.g|i\.e|π\.χ|κ\.ά|κ|Sra|Sr|Dra|Hr|Fr|z\.B|d\.h)\.\s*$/i;
  // A line that hands on to the next: "He told me:", "Although I said,"
  const CONT_PUNCT_RE = /[,:;，：；、\-–]\s*$/;
  const DISPLAY_SPAN = { maxWords: 16, maxChars: 120, maxCues: 3, transPunct: true };

  // fallback (rendered-scrape) mode
  let pollTimer = null;
  let debounceTimer = null;
  let fallbackObserver = null;
  let fallbackObserved = null;
  let fallbackRaf = 0;
  let lastSource = "";
  let lastTransSource = "";
  let lastReqToken = 0;
  const DEBOUNCE_MS = 450;
  const PAIR_SYNC_MS = 320;
  let pairSyncTimer = 0;
  let pairHoldOrig = null;
  let primeVisHits = 0;
  let primeDoubleSaid = false;

  // subtitles read from the picture (ocr.js); see the OCR section below
  let ocr = null;               // the running reader, made on first use
  let domCaptionAt = 0;         // last time the site's own layer had text
  let ocrOfferTimer = 0;
  let subsNeededTimer = 0;      // "turn the subtitles on" notice, see armSubsNeeded
  const subsNeededSaid = new Set();
  const ocrOffered = new Set(); // videos the reader was already offered it on
  let ocrAreaEl = null;         // the read-area editor, while open

  // bookkeeping
  let currentVideoId = videoIdFromLocation();
  let nocuesFallback = false;   // true once we've committed to scrape mode
  // Scrape mode: the language the lines on screen are in, read off the lines
  // (readLineLang). A code, "und" (neither language of the pair) or "" (open).
  let seenLang = "";
  let seenScript = "", seenRecent = [], seenVote = "";
  let blankRecoveries = 0;      // paced re-asks when the overlay stays empty
  let blankNextAt = 0;          // earliest next recovery (the pacing half)
  let rearmedForVideo = false;  // CC already force-toggled once for this video
  const MAX_BLANK_RECOVERIES = 3;
  let configNonce = 0;          // monotonic; echoed by inject.js to reject stale replies

  // export (SRT download) bookkeeping
  let exportSeq = 0;                  // correlation id for export-request round-trips
  const exportWaiters = new Map();   // exportId -> { resolve, timer }

  // v3.4 engine migration: READ-side only, never written back. "engine" is the
  // source of truth; pre-3.4 versions stored only "backend". A stored gtx was a
  // deliberate choice (the old default was tlang) so it survives; everything
  // else lands on "auto". Not writing back keeps not-yet-updated devices on the
  // same sync profile working: old code would read "auto" as gtx.
  function normalizeEngine(got) {
    const e = got && got.engine;
    if (e === "auto" || e === "tlang" || e === "gtx" || e === "byo") return e;
    return got && got.backend === "gtx" ? "gtx" : "auto";
  }

  // ---- orphaned content script ---------------------------------------------
  // Chrome leaves the PREVIOUS content script running in every open tab when
  // the extension is reloaded or updated: a store update does this to every
  // user with YouTube open, not just to us in development. Its timers keep
  // firing, and the first chrome.* call throws "Extension context invalidated":
  // one uncaught error per tick in the page console and in chrome://extensions,
  // an overlay that has quietly stopped translating, and a drag whose position
  // is never saved. Notice it, take the overlay away: this page belongs to the
  // new script now, and go quiet. The tab's next load gets a live one.
  let orphaned = false;
  let navPollTimer = null;
  // Declared here, with the other things goOrphan has to switch off, so it can
  // never be reached before its own `let` has run.
  let blankWatchTimer = null;

  function extensionAlive() {
    try { return !!(chrome.runtime && chrome.runtime.id); } catch (_e) { return false; }
  }

  function goOrphan() {
    if (orphaned) return;
    orphaned = true;
    try { teardownAll(); } catch (_e) { /* ignore */ }
    // Leave no dead control in the player either: this button would still
    // toggle, and would put a subtitle box back that can never translate again.
    try { if (toggleBtn) { toggleBtn.remove(); toggleBtn = null; } } catch (_e) { /* ignore */ }
    moreEl = null;
    try { hideMenuBubble(); } catch (_e) { /* ignore */ }
    try { closeMenu(); } catch (_e) { /* ignore */ }
    try { sumClose(); } catch (_e) { /* ignore */ }
    try { document.removeEventListener("mousedown", onDocMouseDownForMenu, true); } catch (_e) { /* ignore */ }
    try { document.removeEventListener("keydown", onKeyDownForMenu, true); } catch (_e) { /* ignore */ }
    try { document.removeEventListener("selectionchange", flushHeldLines); } catch (_e) { /* ignore */ }
    try { window.removeEventListener("mouseup", onAnyMouseUp, true); } catch (_e) { /* ignore */ }
    try { window.removeEventListener("mouseup", onPhraseUp, true); } catch (_e) { /* ignore */ }
    try { document.removeEventListener("mousedown", onPhraseDismiss, true); } catch (_e) { /* ignore */ }
    try { window.removeEventListener("keydown", onStudyKey, true); } catch (_e) { /* ignore */ }
    try { window.removeEventListener("click", onStrayClick, true); } catch (_e) { /* ignore */ }
    // The one listener this teardown used to leave behind. A dead tab went on
    // answering settings changes: flip anything in the popup afterwards and it
    // put its overlay back and started talking to a worker that is not there.
    try { chrome.storage.onChanged.removeListener(onStorageChanged); } catch (_e) { /* ignore */ }
    try { if (localVoicesTake && window.speechSynthesis) window.speechSynthesis.removeEventListener("voiceschanged", localVoicesTake); } catch (_e) { /* ignore */ }
    // The paused flag lives on speechSynthesis, survives us, and cancel() does
    // not clear it (see ttsFollowPause). An instance that is torn down while
    // holding a pause: an extension reload, which is every ↻ during
    // development: leaves the engine paused for the whole browser, and every
    // later utterance anywhere, including the settings page's Preview, is
    // queued into it and says nothing. Hand it back before dying.
    try {
      if (window.speechSynthesis) { window.speechSynthesis.cancel(); window.speechSynthesis.resume(); }
    } catch (_e) { /* no engine here: nothing to hand back */ }
    // inject.js keeps producing cues for a config it still holds; tell it the
    // listener is gone (plain postMessage: chrome.* is dead by now).
    try { window.postMessage({ source: "ytds-content", type: "bye" }, location.origin); } catch (_e) { /* ignore */ }
    // A connected observer is not idle: it runs its callback on every mutation
    // YouTube makes to the bar, and holds this whole dead scope alive doing it.
    // Timers were being cleared here; this was not.
    if (controlsObserver) {
      try { controlsObserver.disconnect(); } catch (_e) { /* ignore */ }
      controlsObserver = null;
      controlsObserved = null;
    }
    if (navPollTimer) { clearInterval(navPollTimer); navPollTimer = null; }
    if (blankWatchTimer) { clearTimeout(blankWatchTimer); blankWatchTimer = null; }
    // The rest of what this instance hung on the page: the player watch on
    // Netflix and Crunchyroll, the page-wide listeners, the hidden file
    // input, a notice still showing and a word still being said.
    try { if (playerWatchTimer) { clearInterval(playerWatchTimer); playerWatchTimer = 0; } } catch (_e) { /* ignore */ }
    try { window.removeEventListener("resize", scheduleLift); } catch (_e) { /* ignore */ }
    try { if (SITE.navEvent) window.removeEventListener(SITE.navEvent, onNav, true); } catch (_e) { /* ignore */ }
    try { document.removeEventListener("fullscreenchange", onFullscreenChange, true); } catch (_e) { /* ignore */ }
    try { window.removeEventListener("message", onInjectMessage, false); } catch (_e) { /* ignore */ }
    try { window.removeEventListener("pageshow", onPageShow); } catch (_e) { /* ignore */ }
    try { document.removeEventListener("visibilitychange", onVisibilityForBlank); } catch (_e) { /* ignore */ }
    try { if (subFileInput) { subFileInput.remove(); subFileInput = null; } } catch (_e) { /* ignore */ }
    try { hideNotice(); } catch (_e) { /* ignore */ }
    try { stopWordAudio(); } catch (_e) { /* ignore */ }
  }

  // The single door for every chrome.* call in this file. After invalidation
  // they throw synchronously, and no caller should have to know that.
  function extCall(fn) {
    if (orphaned) return false;
    if (!extensionAlive()) { goOrphan(); return false; }
    try { fn(); return true; } catch (_e) { goOrphan(); return false; }
  }

  // ---- settings ------------------------------------------------------------
  // settings.enabled is what this page acts on: the popup's master switch AND
  // not switched off for this site. masterOn holds the master alone.
  let masterOn = true;
  function effectiveOn() { return masterOn && !(settings.siteOff || {})[SITE.id]; }
  // The player button and the menu's Subtitles row: on or off for THIS site
  // only. Someone who wants no second line on YouTube may still want it on
  // bilibili, and switching the whole extension off from one player took it
  // away everywhere. Turning it on from a player also turns the master on:
  // the press says "I want it here".
  function setOnHere(on) {
    const map = Object.assign({}, settings.siteOff || {});
    if (on) delete map[SITE.id]; else map[SITE.id] = true;
    settings.siteOff = map;
    const patch = { siteOff: map };
    if (on && !masterOn) { masterOn = true; patch.enabled = true; }
    settings.enabled = effectiveOn();
    updateToggleState();
    applyStateToDom();
    syncCaptions();
    if (!settings.enabled) closeMenu();
    else if (liveNow() && !fileActive()) sayLive();   // or the press seems to do nothing
    extCall(() => chrome.storage.sync.set(patch));
  }
  function loadSettings() {
    return new Promise((resolve) => {
      // get(null): fetch only what is actually stored, so normalizeEngine can
      // tell "engine never set" apart from an explicit value.
      chrome.storage.sync.get(null, (got) => {
        got = got || {};
        settings = { ...DEFAULTS, ...got };
        masterOn = settings.enabled !== false;
        settings.enabled = effectiveOn();
        // The interface-language table is asked of the worker only when an
        // override is set. On "auto" (every fresh install) nothing is
        // asked: a plain video must be able to play without one worker call
        // (the no-traffic scenarios pin that), and chrome.i18n already
        // answers in the right language then.
        if (got.uiLocale && got.uiLocale !== "auto") loadUiTable();
        settings.engine = normalizeEngine(got);
        // migrate legacy global bgOpacity -> per-line bg opacities if present
        // and the per-line keys were never set.
        if (typeof got.bgOpacity === "number") {
          if (typeof got.origBgOpacity !== "number") settings.origBgOpacity = got.bgOpacity;
          if (typeof got.transBgOpacity !== "number") settings.transBgOpacity = got.bgOpacity;
        }
        resolve();
      });
    });
  }

  // ONLY these keys require re-requesting cues from inject.js; every other key
  // is a pure style/position change that applies live via styleOverlay(). This
  // positive set is the single source of truth for the re-cue decision.
  // The BYO keys belong here too: a different provider/model/endpoint is a
  // different translator, so cached lines from the previous one must go.
  const RECUE_KEYS = new Set([
    "engine", "backend", "targetLang", "byoProvider", "byoModel", "byoBaseUrl", "byoSiteBy",
    // The learning language decides which language the second line is in
    // (see transLang), so it re-captures exactly like the target does.
    "learnLang"
  ]);

  // Held so teardown can take it back. An orphaned script kept answering
  // storage changes: flip any setting in the popup afterwards and the dead
  // tab put its overlay back and started talking to a worker that is not
  // there: the one listener goOrphan did not remove.
  const onStorageChanged = (changes, area) => {
    if (orphaned) return;
    if (area === "sync" && changes.uiLocale) {
      const v = changes.uiLocale.newValue;
      if (v && v !== "auto") loadUiTable(); else uiTable = null;
    }
    // A key typed or fixed on the settings page: give the voice service
    // another chance instead of staying on the browser's voice.
    if (area === "local" && changes.ttsKeys && ttsLocalFallback) {
      ttsLocalFallback = false;
      ttsAheadOff = false;
      ttsFailRun = 0;
    }
    if (area !== "sync") return;
    let needRecue = false;
    const wasOn = !!settings.enabled;
    for (const k of Object.keys(changes)) {
      if (k === "enabled") {
        masterOn = ("newValue" in changes[k]) ? changes[k].newValue !== false : true;
        continue;
      }
      if (k in settings) {
        const oldV = settings[k];
        // A removed key (the popup's reset removes a few) arrives with no
        // newValue at all; mirroring that as undefined is not "back to default".
        settings[k] = ("newValue" in changes[k]) ? changes[k].newValue : DEFAULTS[k];
        if (k === "engine") settings.engine = normalizeEngine(settings);
        if (RECUE_KEYS.has(k) && oldV !== settings[k]) {
          needRecue = true;
        }
      }
    }
    // The master switch or this site's switch: whichever moved, what counts is
    // whether this page went from on to off or back.
    if ("enabled" in changes || "siteOff" in changes) settings.enabled = effectiveOn();
    const flipped = !!settings.enabled !== wasOn;
    // Cues are asked for again only when the switch turned on; a RECUE key
    // asks below, and anything else is style.
    applyStateToDom(flipped && !!settings.enabled);
    if (overlay) styleOverlay();   // position/fonts/colors/bg/stroke/sizes apply live
    if (flipped) { updateToggleState(); syncCaptions(); }   // flipped from popup or another tab
    // …and switching ON re-arms the still-blank watch, which stops re-arming
    // itself while the extension is off (armBlankWatch checks before looping).
    if (flipped && settings.enabled) armBlankWatch();
    // The in-player menu shows these same keys. Flipped from the popup or
    // another tab while it is open, its ticks went stale and the next press
    // acted on what the screen showed: the opposite of what was wanted. And
    // with the whole extension switched off elsewhere, a live menu was left
    // floating over a player whose overlay had just been torn down.
    paintMenuRows();
    if (flipped && !settings.enabled) closeMenu();
    // Read-aloud off, or a different voice/provider: what is queued or sounding
    // belongs to the old setting: stop it rather than letting it finish wrong.
    // targetLang belongs here too, and did not use to: it goes down the recue
    // path, which clears the translation cache and bumps the CUE epoch but not
    // the read-aloud one. So a line already in flight came back and was spoken
    // - in the language the viewer had just moved off: over an overlay that
    // was blank, waiting for the new one. The window survived that on its own
    // (a held line is only used when its text still matches), but the line on
    // screen had no such check.
    // targetLang is compared by VALUE, not by presence: it is the one key in
    // this list that is also in RECUE_KEYS, where a no-op write is already
    // known to happen, and cutting off the line being spoken for a write that
    // changed nothing is a worse answer than doing nothing.
    const moved = (k) => k in changes && changes[k] &&
      changes[k].oldValue !== changes[k].newValue;
    // The learning language and the read-aloud choice move the spoken line to
    // another language as surely as the target does.
    const langMoved = moved("targetLang") || moved("learnLang") || moved("ttsRead");
    if (("ttsEnabled" in changes && !settings.ttsEnabled) ||
        "ttsProvider" in changes || "ttsVoice" in changes || langMoved) {
      ttsStop();
    }
    // The complaint belonged to the old configuration: keeping it would make a
    // fresh provider look broken before it has been asked for a single line.
    // Region is in this list and not in the one above: it changes nothing that
    // is queued, but it is exactly what turns a failing Azure into a working one.
    // The switch is here because it sits directly above the message: flipping
    // it off and on is what a reader does when they see one, and the same
    // complaint coming back before the re-enabled engine has been asked for a
    // single line reads as "still broken". The language is here because
    // unsupportedTarget asks the reader to change it: a complaint that outlives
    // being obeyed is telling them to do the thing they just did.
    if ("ttsProvider" in changes || "ttsVoice" in changes || "ttsRegion" in changes ||
        langMoved || ("ttsEnabled" in changes && settings.ttsEnabled)) {
      ttsErr = "";
      ttsFailRun = 0;
      if (ttsLocalFallback) { ttsLocalFallback = false; ttsAheadOff = false; }  // the new voice gets its chance
    }
    // A different voice has a different start-up cost; the measured average
    // belongs to the voice it was measured on.
    if ("ttsProvider" in changes || "ttsVoice" in changes) ttsLocalNetEma = 0;
    // Loudness is a live control: the options slider should be audible on the
    // line that is speaking, not on the next one. Duck depth stays per-line:
    // it is sent with each duck message, and restore compares what was SET.
    if ("ttsVolume" in changes && ttsAudio) {
      try { ttsAudio.volume = Math.max(0, Math.min(1, settings.ttsVolume / 100)); }
      catch (_e) { /* ignore */ }
    }
    // Duck depth is live too, while a line is actually ducking. The two sliders
    // now sit next to each other in the popup: one of them answering on the
    // next line and the other at once reads as the slower one being broken.
    // Off-air it needs no message: the next duck carries the new depth.
    // localUtter as well as ttsAudio: the browser's own voice is the provider
    // everybody starts on, and it has no audio element, so on the default
    // engine this slider did nothing at all while a line was being read, which
    // is the only time it does anything.
    if ("ttsDuckPct" in changes &&
        ((ttsAudio && !ttsAudio.paused && !ttsAudio.ended) || localUtter)) {
      ttsDuck(true, ttsFit);
    }
    // Same-language/dedupe paints depend on WHICH line is visible (the single
    // line migrates to whichever is shown): re-render the active cue, and
    // re-process the scraped caption, under the new setting instead of leaving
    // the box empty until the next caption change.
    if ("showOriginal" in changes) {
      if (cueTimer) activeCueIdx = -1;
      if (pollTimer) { lastSource = ""; lastTransSource = ""; }
    }
    // engine / targetLang changed: re-request cues from inject.js
    if (needRecue && settings.enabled) {
      transCache.clear();
      transInflight.clear();
      gtxNetFails = 0;
      gtxFellBack = false;          // fresh engine/lang choice: give gtx a new chance
      clearPendingTimer();
      // The current cue loop is now running against stale translation data
      // (old tlang alignment / old gtx cache). Drop the translation source and
      // bump the epoch so the loop degrades cleanly (no wrong-but-plausible
      // lines) and stale in-flight gtx callbacks are ignored until fresh cues
      // arrive from inject.js. Sentence groups stay: they are a pure function
      // of the unchanged cueList (onCues rebuilds/clears them with fresh data).
      tcueList = null;
      cueAligned = null;
      cueSameLang = false;          // the new target may need translating again
      cueTransLang = "";
      cueEpoch++;
      activeGroupIdx = -1;
      if (cueTimer) {
        activeCueIdx = -1;          // force re-render of translation on next tick
        setTranslation("", "");
      }
      sendConfig();
    }
    // Lines read off the screen: the subtitles are the same ones, but what
    // they are translated into may not be, so the line showing is done again.
    if (pollTimer && (needRecue || "thirdLine" in changes)) {
      if (seenLang === "und") seenLang = "";        // it was judged against the old pair
      lastSource = "";
      lastTransSource = "";
    }
    // A file of the reader's own stands in for the site's track: inject's
    // fresh capture is ignored for it, so the file is re-applied under the
    // new languages instead.
    if (needRecue && settings.enabled && fileActive()) applyFileSubs();
    // The picture switched on or off for this site, or preferred: ask the
    // adapter again, so a track wins back (or gives way) as the rule now says.
    if (["ocrSites", "ocrPrefer", "ocrLang", "ocrEngine", "ocrAreas", "learnLang"].some((k) => k in changes)) {
      if (ocr) ocr.reset();
      ocrSync();
      if (("ocrSites" in changes || "ocrPrefer" in changes) && settings.enabled && !fileActive()) {
        sendConfig();
      }
    }
    if (("thirdLine" in changes || moved("targetLang")) && activeCueIdx >= 0 &&
        cueList && cueList[activeCueIdx]) {
      setOriginal(cueList[activeCueIdx].text);
    }
    if (area === "sync" && ("wordAi" in changes || "byoProvider" in changes || "byoModel" in changes)) {
      wordInfoCache.clear();
      if (globalThis.DS_PINYIN && DS_PINYIN.clearReadings) DS_PINYIN.clearReadings();
      rewriteLines();
    } else if (area === "sync" && ("pinyinMode" in changes || "toneColors" in changes)) rewriteLines();
  };
  try { chrome.storage.onChanged.addListener(onStorageChanged); } catch (_e) { /* ignore */ }

  // ---- skin --------------------------------------------------------------
  // The look picked in the settings (uiSkin) paints the player's own menu,
  // word card, summary and notices too. Its colours are page-level custom
  // properties under --ytds-*, which no site uses; content.css falls back to
  // the default look when none is set. Values mirror skins.css (checked by
  // tools/test-integrity.js).
  const SKIN_KEYS = ["bg", "surface", "surface-2", "line", "txt", "muted", "accent", "scroll", "line-hi"];
  const PLAYER_SKINS = {
    ember: ["#140e0a", "#1c1510", "#261c16", "#3a2c22", "#f3ece4", "#b9a89a", "#ec9e5d", "#4a382c", "#5e4838"],
    mocha: ["#1a1815", "#262220", "#322c28", "#453e38", "#eaddcf", "#a5998e", "#8ba876", "#574d45", "#6b5f55"],
    ink: ["#000000", "#0c0c0e", "#16161a", "#2a2a32", "#ececf1", "#9a9aa8", "#8ba3c7", "#26262e", "#3a3a45"],
    dusk: ["#121018", "#1a1722", "#231f2c", "#332e42", "#ece8f4", "#a89bb8", "#b794f6", "#3b3550", "#4e4668"],
    neon: ["#07080c", "#0d0f16", "#141826", "#1e2333", "#e8ecf1", "#8f97ad", "#38e8ff", "#232a3d", "#33405c"],
  };
  function applySkin(id) {
    const root = document.documentElement;
    const vals = PLAYER_SKINS[id];
    for (let i = 0; i < SKIN_KEYS.length; i++) {
      if (vals) root.style.setProperty("--ytds-" + SKIN_KEYS[i], vals[i]);
      else root.style.removeProperty("--ytds-" + SKIN_KEYS[i]);
    }
  }
  try {
    chrome.storage.sync.get({ uiSkin: "default" }, (got) => { void chrome.runtime.lastError; applySkin(got && got.uiSkin); });
    chrome.storage.onChanged.addListener((ch, area) => { if (area === "sync" && ch.uiSkin) applySkin(ch.uiSkin.newValue); });
  } catch (_e) { /* extension context gone */ }

  // ---- generic helpers -----------------------------------------------------
  // Site-specific answers come from the adapter (sites/<site>/site.js),
  // loaded before this file. These names are kept so the core reads the same.
  // Function declarations, not consts: they are hoisted, and the top of this
  // file already calls videoIdFromLocation() during setup.
  function videoIdFromLocation() { return SITE.videoId(); }
  function isShorts() { return SITE.isShorts(); }
  function isVideoPage() { return SITE.isVideoPage(); }
  function getPlayer() { return SITE.getPlayer(); }
  function isAdShowing() { return SITE.isAdShowing(); }
  function getVideo() { return SITE.getVideo(); }
  function readNativeCaption() { return SITE.readNativeCaption(); }

  // ---- overlay -------------------------------------------------------------
  function ensureOverlay() {
    const player = getPlayer();
    if (!player) return null;
    if (overlay && overlay.isConnected) {
      // The adapter can name a different mount than last time (Crunchyroll:
      // the fullscreen element, or a wrapper that only now has its size);
      // the box follows it instead of staying behind, invisible.
      if (overlay.parentNode !== player) {
        player.appendChild(overlay);
        player.classList.add("ytds-host");
        observePlayerControls(player);
        if (settings.autoSize) { watchPlayerSize(); paintSizes(); }
      }
      return overlay;
    }

    overlay = document.createElement("div");
    overlay.id = "ytds-overlay";
    transEl = document.createElement("div");
    transEl.className = "ytds-line ytds-trans";
    transEl.dir = "auto";           // Arabic, Hebrew: punctuation on the right side
    origEl = document.createElement("div");
    origEl.className = "ytds-line ytds-orig";
    origEl.dir = "auto";

    overlay.appendChild(transEl);
    overlay.appendChild(origEl);
    for (const el of [transEl, origEl]) {
      el.addEventListener("mousedown", onLineMouseDown);
      el.addEventListener("contextmenu", onLineContextMenu);
      el.addEventListener("click", onWordClick);
      el.addEventListener("mouseover", onWordOver);
      el.addEventListener("mouseout", onWordOut);
    }
    buildHandle();                  // drag grip (its listeners die with overlay)
    buildResizeGrips();
    overlay.classList.toggle("ytds-shorts", isShorts());
    // Everything we put on the player is positioned against it. A wrapper the
    // adapter picked that is not positioned itself would let the lines and the
    // button land against some outer box instead.
    if (SITE.id !== "youtube") {
      try { if (getComputedStyle(player).position === "static") player.style.position = "relative"; } catch (_e) { /* ignore */ }
    }
    player.appendChild(overlay);
    // A site-neutral hook for "the pointer is over the player": the grips'
    // visibility on sites whose own player classes say nothing usable.
    player.classList.add("ytds-host");
    observePlayerControls(player);  // lift the overlay off the control bar
    styleOverlay();
    return overlay;
  }

  // A small round grip in the overlay's top-left corner. It is the only
  // pointer-events:auto child; all drag listeners are attached to it (plus
  // pointer capture), so removing the overlay removes every listener with no
  // document-level leaks across SPA navigation.
  // Clicks on our own controls are ours: bubbling on, a click paused the
  // player and a double click took it fullscreen.
  function swallowClicks(el) {
    for (const ev of ["click", "dblclick"]) el.addEventListener(ev, (e) => e.stopPropagation());
  }
  function buildHandle() {
    handleEl = document.createElement("div");
    swallowClicks(handleEl);
    handleEl.className = "ytds-handle";
    handleEl.title = t("handleTitle", "拖动移动字幕 · 双击复位");
    handleEl.setAttribute("aria-label", t("handleAria", "拖动移动字幕，双击复位"));
    // Six-dot grip rather than a move cross: the dots are the universal
    // "you can drag this" symbol (tables, task boards, list rows all use it),
    // while arrows read as "this is a move tool". Laid out 3x2 to match the
    // horizontal bar: a 2x3 column in a wide bar looks like a mistake.
    handleEl.innerHTML =
      '<svg viewBox="0 0 17 12" fill="currentColor">' +
      '<circle cx="3.5" cy="3.5" r="1.5"/><circle cx="8.5" cy="3.5" r="1.5"/>' +
      '<circle cx="13.5" cy="3.5" r="1.5"/><circle cx="3.5" cy="8.5" r="1.5"/>' +
      '<circle cx="8.5" cy="8.5" r="1.5"/><circle cx="13.5" cy="8.5" r="1.5"/></svg>';

    handleEl.addEventListener("pointerdown", onHandlePointerDown);
    handleEl.addEventListener("pointermove", onHandlePointerMove);
    handleEl.addEventListener("pointerup", onHandlePointerUp);
    handleEl.addEventListener("pointercancel", onHandlePointerUp);
    handleEl.addEventListener("dblclick", onHandleDblClick);

    overlay.appendChild(handleEl);
  }

  function buildResizeGrips() {
    for (const edge of ["l", "r", "br"]) {
      const g = document.createElement("div");
      g.className = "ytds-resize ytds-resize-" + edge;
      g.dataset.edge = edge;
      g.title = t("resizeTitle", "Drag to resize the subtitles");
      g.addEventListener("pointerdown", onResizeDown);
      g.addEventListener("pointermove", onResizeMove);
      g.addEventListener("pointerup", onResizeUp);
      g.addEventListener("pointercancel", onResizeUp);
      swallowClicks(g);
      overlay.appendChild(g);
    }
  }
  function onResizeDown(e) {
    if (!overlay) return;
    const r = overlay.getBoundingClientRect();
    if (!r.width || !r.height) return;
    resizing = { edge: e.currentTarget.dataset.edge, x: e.clientX, y: e.clientY,
      w: r.width, h: r.height,
      orig: Number(settings.origSize) || 22, trans: Number(settings.transSize) || 24,
      moved: false };
    e.currentTarget.classList.add("ytds-dragging");
    overlay.classList.add("ytds-drag", "ytds-notrans");
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_e) { /* ignore */ }
    e.preventDefault();
    e.stopPropagation();
  }
  function onResizeMove(e) {
    if (!resizing) return;
    const dx = e.clientX - resizing.x, dy = e.clientY - resizing.y;
    if (!resizing.moved && Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
    resizing.moved = true;
    // The box is centred on its anchor, so an edge moving dx changes the
    // width by 2*dx. The corner averages the width and height ratios.
    const fw = resizing.edge === "l" ? (resizing.w - 2 * dx) / resizing.w
      : (resizing.w + 2 * dx) / resizing.w;
    const fh = (resizing.h + 2 * dy) / resizing.h;
    const f = Math.max(0.3, resizing.edge === "br" ? (fw + fh) / 2 : fw);
    const clampSize = (v) => Math.max(RESIZE_MIN_PX, Math.min(RESIZE_MAX_PX, Math.round(v)));
    settings.origSize = clampSize(resizing.orig * f);
    settings.transSize = clampSize(resizing.trans * f);
    paintSizes();
    e.preventDefault();
    e.stopPropagation();
  }
  function onResizeUp(e) {
    if (!resizing) return;
    const moved = resizing.moved;
    resizing = null;
    try { e.currentTarget.classList.remove("ytds-dragging"); } catch (_e) { /* ignore */ }
    if (overlay) overlay.classList.remove("ytds-drag", "ytds-notrans");
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch (_e) { /* ignore */ }
    if (!moved) return;
    applyPosition();
    extCall(() => chrome.storage.sync.set({
      origSize: settings.origSize, transSize: settings.transSize }));
  }

  // ---- first-run discovery -------------------------------------------------
  // The grip is invisible until the pointer is near the player, which is exactly
  // why people never find it (a store review said "there are only three
  // positions"). New installs get it shown, and gently pulsed, on their first
  // few videos. The counter is written by background.js on install ONLY:
  // upgrades must not pester people who already know how to drag.
  let hintedThisVideo = false;

  function flashHandle(ms) {
    if (!overlay || !handleEl) return false;
    overlay.classList.add("ytds-hint");
    setTimeout(() => {
      if (overlay) overlay.classList.remove("ytds-hint");
    }, ms || 2400);
    return true;
  }

  function maybeHintHandle() {
    if (hintedThisVideo || !overlay || !handleEl) return;
    hintedThisVideo = true;                    // one shot per video either way
    extCall(() => chrome.storage.local.get({ handleHintsLeft: 0 }, (got) => {
      const left = Number(got && got.handleHintsLeft) || 0;
      if (left <= 0) return;
      extCall(() => chrome.storage.local.set({ handleHintsLeft: left - 1 }));
      flashHandle(3600);
    }));
  }

  // The corner menu gets the same bargain: a 9px arrow is the door to
  // read-aloud, copy, summary and settings, and nobody finds it unprompted
  // (the owner's call, 2026-09-01: teach it in onboarding AND pulse it).
  // Unlike the grip, UPDATES seed this one too: the menu is new, so
  // long-time users have never seen the arrow either (background.js seeds
  // once). Opened once = discovered = retired for good.
  let menuHintedThisVideo = false;
  let menuHintKilled = false;
  let menuBubbleEl = null;
  let menuBubbleTimer = null;

  // The words half of the hint: a one-time callout above the button saying
  // what the arrow IS. The pulse alone was judged too small on the real
  // machine (the arrow is 9px; owner, 2026-09-01): the bubble carries the
  // meaning and is itself the door: clicking it opens the menu.
  function hideMenuBubble() {
    if (menuBubbleTimer) { clearTimeout(menuBubbleTimer); menuBubbleTimer = null; }
    if (menuBubbleEl) { menuBubbleEl.remove(); menuBubbleEl = null; }
  }

  function showMenuBubble() {
    hideMenuBubble();
    const player = getPlayer();
    if (!player || !toggleBtn || !toggleBtn.isConnected) return;
    const b = document.createElement("div");
    b.className = "ytds-menu-bubble";
    b.textContent = ct("menuHintBubble",
      "朗读、视频总结、选中复制，都在这个小箭头菜单里");
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      openMenu();                              // openMenu retires the hint
    });
    player.appendChild(b);
    // Above the button, tail near the arrow. Measured, not guessed: the
    // control bar's height varies with player size and theater mode.
    const pr = player.getBoundingClientRect();
    const br = toggleBtn.getBoundingClientRect();
    if (br.width && br.height && pr.width) {
      b.style.right = Math.max(8, Math.round(pr.right - br.right - 2)) + "px";
      b.style.bottom = Math.round(pr.bottom - br.top + 10) + "px";
    } else {
      // Mid-SPA-navigation the button can measure 0x0 (caught on the real
      // machine: the bubble computed itself into the middle of the frame).
      // A fixed bottom-right anchor is where the button will be anyway.
      b.style.right = "12px";
      b.style.bottom = "64px";
    }
    menuBubbleEl = b;
    menuBubbleTimer = setTimeout(hideMenuBubble, 6500);
  }

  function maybeHintMenu() {
    if (menuHintedThisVideo || menuHintKilled) return;
    if (!toggleBtn || !toggleBtn.isConnected || !moreEl) return;
    menuHintedThisVideo = true;                // one shot per video either way
    extCall(() => chrome.storage.local.get({ menuHintsLeft: 0 }, (got) => {
      const left = Number(got && got.menuHintsLeft) || 0;
      if (left <= 0 || menuHintKilled) return;
      extCall(() => chrome.storage.local.set({ menuHintsLeft: left - 1 }));
      if (!toggleBtn || !toggleBtn.isConnected) return;
      toggleBtn.classList.add("ytds-menu-hint");
      showMenuBubble();
      setTimeout(() => {
        if (toggleBtn) toggleBtn.classList.remove("ytds-menu-hint");
      }, 6500);
    }));
  }

  function onHandlePointerDown(e) {
    const player = getPlayer();
    if (!player) return;
    dragging = true;
    dragMoved = false;              // no real movement yet: a bare click won't persist
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    // Record the offset between the pointer and the overlay's CURRENT center so
    // the grabbed point stays under the cursor (no first-move teleport). The
    // handle sits at the overlay's top-left corner, ~half the box away from
    // center, so without this the box would jump when the drag begins.
    if (overlay) {
      const orect = overlay.getBoundingClientRect();
      dragGrabDx = e.clientX - (orect.left + orect.width / 2);
      dragGrabDy = e.clientY - (orect.top + orect.height / 2);
    } else {
      dragGrabDx = 0;
      dragGrabDy = 0;
    }
    handleEl.classList.add("ytds-dragging");
    // Lift the whole box while it is being moved: without it the user is
    // dragging text with no visible edges and cannot tell what they grabbed.
    overlay.classList.add("ytds-drag");
    overlay.classList.remove("ytds-hint");     // a real drag ends the hint
    // Drop the lift and kill transitions for the gesture: the box must track
    // the cursor exactly, not float `controlsLift` px above it.
    controlsLift = 0;
    overlay.classList.add("ytds-notrans");
    try { handleEl.setPointerCapture(e.pointerId); } catch (_e) { /* ignore */ }
    e.preventDefault();
    e.stopPropagation();
  }

  function onHandlePointerMove(e) {
    if (!dragging) return;
    const player = getPlayer();
    if (!player) return;
    // Ignore sub-threshold jitter so a plain click never flips to custom mode.
    if (!dragMoved) {
      if (Math.abs(e.clientX - dragStartX) < DRAG_THRESHOLD &&
          Math.abs(e.clientY - dragStartY) < DRAG_THRESHOLD) {
        return;
      }
      dragMoved = true;
    }
    const rect = player.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    // Subtract the grab offset so the overlay center tracks the point the user
    // actually grabbed rather than snapping the center onto the cursor.
    const cx = e.clientX - dragGrabDx;
    const cy = e.clientY - dragGrabDy;
    // The stored position is the box CENTRE, so clamping it to 0..100 still lets
    // half the box hang outside the player: dragging to the bottom cut the
    // lower subtitle line in half (reported on both windowed and fullscreen).
    // Clamp by half the box, and leave room above it for the grip, which lives
    // outside the box and would otherwise be pushed off-screen at the top.
    const orect = overlay.getBoundingClientRect();
    const halfW = orect.width ? (orect.width / 2 / rect.width) * 100 : 0;
    const halfH = orect.height ? (orect.height / 2 / rect.height) * 100 : 0;
    const gripPct = (HANDLE_ROOM_PX / rect.height) * 100;
    const xpct = clampRange(((cx - rect.left) / rect.width) * 100, halfW, 100 - halfW);
    const ypct = clampRange(((cy - rect.top) / rect.height) * 100,
                            halfH + gripPct, 100 - halfH);
    settings.posMode = "custom";
    settings.posXpct = xpct;
    settings.posYpct = ypct;
    applyPosition();                // smooth live feedback; no storage write
    e.preventDefault();
  }

  function onHandlePointerUp(e) {
    if (!dragging) return;
    dragging = false;
    handleEl.classList.remove("ytds-dragging");
    if (overlay) {
      overlay.classList.remove("ytds-notrans");
      overlay.classList.remove("ytds-drag");
    }
    computeLift();                 // ease back off the control bar if needed
    try { handleEl.releasePointerCapture(e.pointerId); } catch (_e) { /* ignore */ }
    // Only persist when a REAL drag happened. A bare click (no movement) must
    // not flip posMode to custom or move the box, and must not race the
    // dblclick reset (which clears this timer anyway).
    if (!dragMoved) return;
    // persist ONCE (coalesced) at the end of the gesture
    if (dragSaveTimer) clearTimeout(dragSaveTimer);
    dragSaveTimer = setTimeout(() => {
      dragSaveTimer = null;
      extCall(() => chrome.storage.sync.set({
        posMode: "custom",
        posXpct: settings.posXpct,
        posYpct: settings.posYpct
      }));
    }, 60);
  }

  function onHandleDblClick(e) {
    e.preventDefault();
    e.stopPropagation();
    // Cancel any pending drag-save timer; otherwise the still-pending write from
    // the preceding pointerup(s) fires ~60ms later and clobbers this reset back
    // to a custom position. Also drop any in-progress drag state.
    if (dragSaveTimer) { clearTimeout(dragSaveTimer); dragSaveTimer = null; }
    dragging = false;
    dragMoved = false;
    settings.posMode = "preset";
    applyPosition();
    extCall(() => chrome.storage.sync.set({ posMode: "preset" }));
  }

  // ---- control-bar avoidance ----------------------------------------------
  // Native YouTube captions shift up while the control bar is shown so the
  // progress bar never sits on top of the text; mirror that. controlsLift is
  // the px the overlay is raised by; it is folded into applyPosition so preset
  // AND dragged custom positions both step aside. Recomputed when the player's
  // class flips (ytp-autohide) and when the rendered text changes height.
  let controlsLift = 0;
  let liftObserver = null;
  let liftRaf = 0;

  // Coalesce triggers (class mutations fire in bursts while the cursor rides
  // the progress bar) into one computation per frame.
  let liftWasAutohide = null;   // last seen state; null = not yet observed
  function scheduleLift() {
    if (liftRaf) return;
    liftRaf = requestAnimationFrame(() => {
      liftRaf = 0;
      computeLift();
      // The controls the menu is anchored to just slid away: a menu floating
      // alone over the picture is debris: it goes with them. On the EDGE
      // into autohide only, never on mere presence of the class: unrelated
      // class churn while the bar is already hidden must not eat the menu
      // (the rig's player is even BORN with ytp-autohide).
      const pl = getPlayer();
      const hid = SITE.controlsHidden(pl);
      if (menuEl && hid && liftWasAutohide === false) closeMenu();
      liftWasAutohide = hid;
    });
  }

  function observePlayerControls(player) {
    if (liftObserver) liftObserver.disconnect();
    liftWasAutohide = null;            // a new player gets a fresh edge
    liftObserver = new MutationObserver(scheduleLift);
    liftObserver.observe(player, { attributes: true, attributeFilter: ["class"] });
    computeLift();
  }

  // A dragged position is stored as the box CENTRE, so it stays valid only for
  // the box size it was chosen with. A later, longer subtitle wraps to two lines
  // and the box grows both ways from that centre, which is how the bottom line
  // ended up cut off again after the drag-time clamp (intermittent, because it
  // depends on how long the next sentence happens to be). So re-clamp on every
  // relayout: text change, resize, fullscreen. In memory only: persisting on
  // every caption change would be write spam, and the stored value gets clamped
  // again on the next paint anyway.
  function clampCustomIntoView() {
    if (settings.posMode !== "custom" || !overlay || dragging) return;
    const player = getPlayer();
    if (!player) return;
    const rect = player.getBoundingClientRect();
    const orect = overlay.getBoundingClientRect();
    if (!rect.width || !rect.height || !orect.height) return;
    const halfW = (orect.width / 2 / rect.width) * 100;
    const halfH = (orect.height / 2 / rect.height) * 100;
    const gripPct = (HANDLE_ROOM_PX / rect.height) * 100;
    const x = clampRange(settings.posXpct, halfW, 100 - halfW);
    const y = clampRange(settings.posYpct, halfH + gripPct, 100 - halfH);
    if (Math.abs(x - settings.posXpct) < 0.3 && Math.abs(y - settings.posYpct) < 0.3) {
      return;                                   // already inside: no reflow
    }
    settings.posXpct = x;
    settings.posYpct = y;
    // Instantly, not over the 0.18s `top` transition that content.css uses for
    // the control-bar lift: this is a hard constraint, and animating it left the
    // box measurably outside the player for the whole transition (28px for
    // ~180ms in the geometry rig: long enough to screenshot, which is how it
    // was reported). The lift keeps its easing; only the correction skips it.
    overlay.classList.add("ytds-notrans");
    applyPosition();
    // Force the style to take effect before the transition comes back.
    void overlay.offsetHeight;
    requestAnimationFrame(() => {
      if (overlay && !dragging) overlay.classList.remove("ytds-notrans");
    });
  }

  function computeLift() {
    if (!overlay || dragging) return;      // mid-drag: stay 1:1 with the cursor
    clampCustomIntoView();                 // box may have grown since the drag
    let lift = 0;
    try {
      const player = getPlayer();
      if (player && !SITE.controlsHidden(player)) {
        const bar = SITE.controlsBar(player);
        if (bar && bar.offsetParent !== null) {
          const p = player.getBoundingClientRect();
          const o = overlay.getBoundingClientRect();
          const b = bar.getBoundingClientRect();
          // Only the bottom preset and dragged custom positions avoid the bar
          // (top/center presets never reach it, and applyPosition would have
          // nowhere to fold a lift into for them anyway).
          const eligible = settings.posMode === "custom" || settings.position === "bottom";
          if (eligible && p.height && o.height && b.height) {
            // Derive the UNLIFTED bottom edge from layout math, never from the
            // overlay's live rect: top/bottom are transitioned, so a rect read
            // mid-animation fed the previous lift back into the measurement
            // and the value oscillated while the cursor rode the progress bar
            // (class mutations retriggered this at animation midpoints).
            // Heights are not animated, so o.height is safe to use.
            const baseBottom = settings.posMode === "custom"
              ? p.top + (clampPct(settings.posYpct) / 100) * p.height + o.height / 2
              : p.bottom - (isShorts() ? 0.18 : 0.08) * p.height;
            const intrude = baseBottom - (b.top - 6);
            if (intrude > 0) lift = Math.min(Math.round(intrude), 160);
          }
        }
      }
    } catch (_e) { /* ignore */ }
    // Hysteresis: the bar's own hover states wiggle its rect by a few px:
    // absorb that instead of re-animating the overlay for every pixel.
    if (lift && controlsLift && Math.abs(lift - controlsLift) <= 4) return;
    if (lift !== controlsLift) {
      controlsLift = lift;
      applyPosition();
    }
  }

  // Player size changes without a class mutation (window resize, theater
  // toggle mid-hover): re-check on resize too.
  window.addEventListener("resize", scheduleLift);

  // Apply ONLY positioning (shared by styleOverlay + live drag feedback).
  function applyPosition() {
    if (!overlay) return;
    if (settings.posMode === "custom") {
      overlay.classList.remove("ytds-pos-bottom", "ytds-pos-center", "ytds-pos-top");
      const x = clampPct(settings.posXpct);
      const y = clampPct(settings.posYpct);
      overlay.style.left = x + "%";
      overlay.style.top = controlsLift
        ? "calc(" + y + "% - " + controlsLift + "px)"
        : y + "%";
      overlay.style.bottom = "auto";
      overlay.style.transform = "translate(-50%, -50%)";
    } else {
      // preset: hand control back to the CSS classes (+ lift when needed)
      overlay.style.left = "";
      overlay.style.top = "";
      overlay.style.bottom =
        (settings.position === "bottom" && controlsLift)
          ? "calc(" + (isShorts() ? 18 : 8) + "% + " + controlsLift + "px)"
          : "";
      overlay.style.transform = "";
      overlay.classList.remove("ytds-pos-bottom", "ytds-pos-center", "ytds-pos-top");
      overlay.classList.add("ytds-pos-" + settings.position);
    }
  }

  // Which language each line is in, so the browser picks that language's
  // glyphs. Han characters are drawn differently in Chinese, Japanese and
  // Taiwanese typography，直 角 骨 社 are not the same shape, and a browser
  // told nothing falls back to whatever its own default is. Measured with
  // Chrome's own CSS.getPlatformFontsForNode, 2026-09-03, on a stock macOS:
  //   no lang        -> PingFang SC / Songti SC   (Simplified Chinese forms)
  //   lang="ja"      -> Hiragino Kaku Gothic ProN (Japanese forms)
  //   lang="zh-Hant" -> PingFang TC               (Traditional forms)
  // So every Japanese line this extension has ever drawn was drawn in
  // Simplified Chinese shapes, whatever font the reader had picked.
  //
  // The track's own language comes out of the id we already hold: normKey
  // keeps the lang parameter, dropping only fmt/tlang/pot. No new message,
  // no new permission.
  function langTag(raw) {
    // inject's trackLangOf hands back whatever the URL said, uncleaned, and
    // YouTube does emit legacy and odd values. A malformed tag and "und"
    // both behave EXACTLY like setting nothing (measured across 17 shapes),
    // so an unchecked value would silently buy nothing: the worst way for
    // this to fail, because the overlay looks fine and is still wrong.
    const v = String(raw || "").trim();
    if (!v || v.toLowerCase() === "und") return "";
    try { new Intl.Locale(v); } catch (_e) { return ""; }
    return v;
  }

  // ---- saved language pairs --------------------------------------------------
  // A pair is a learning language and "My language" together (Arabic for a
  // Russian speaker, Chinese for the same reader). With pairAuto on, a video
  // spoken in a pair's learning language switches to that pair, once per
  // video, so the reader's own pick later in the video stands.
  let autoPairFor = "";
  function pairList() {
    const raw = Array.isArray(settings.langPairs) ? settings.langPairs : [];
    return raw.filter((p) => p && typeof p.learn === "string" && p.learn && typeof p.native === "string" && p.native);
  }
  function spokenBase(c) {
    const b = String(c || "").toLowerCase().split(/[-_]/)[0];
    return ({ cmn: "zh", iw: "he", in: "id", nb: "no", tl: "fil" })[b] || b;
  }
  function langAutonym(code) {
    try {
      const n = new Intl.DisplayNames([code], { type: "language" }).of(code);
      return n ? n.charAt(0).toLocaleUpperCase(code) + n.slice(1) : code;
    } catch (_e) { return code; }
  }
  function pairLabel(p) { return langAutonym(p.learn) + " \u2192 " + langAutonym(p.native); }
  function isCurrentPair(p) {
    return sameLangCode(p.learn, settings.learnLang) && sameLangCode(p.native, settings.targetLang);
  }
  function applyPair(p) {
    if (!p) return;
    // Storage first, settings after: the change listener compares old and new
    // to decide that the cues must be fetched again for the new pair.
    extCall(() => chrome.storage.sync.set({ learnLang: p.learn, targetLang: p.native }));
  }
  function maybeAutoPair(data) {
    if (!settings.pairAuto || fileActive()) return false;
    const vid = currentVideoId;
    if (!vid || autoPairFor === vid) return false;
    // The track these cues came with: maybeAutoPair runs before onCues adopts
    // data.trackId, so the stored id still names the previous track here.
    const spoken = String((data && data.audioLang) || trackLang((data && data.trackId) || "") || "");
    if (!spoken) return false;
    autoPairFor = vid;
    const pairs = pairList();
    if (!pairs.length) return false;
    const sb = spokenBase(spoken);
    // Already learning it, or a video in the reader's own language: stay.
    if (spokenBase(settings.learnLang) === sb || spokenBase(settings.targetLang) === sb) return false;
    // Prefer a pair that keeps the reader's current own language.
    const hits = pairs.filter((p) => spokenBase(p.learn) === sb);
    const p = hits.find((x) => sameLangCode(x.native, settings.targetLang)) || hits[0];
    if (!p || isCurrentPair(p)) return false;
    applyPair(p);
    showNotice(tsub("pairSwitched", [pairLabel(p)], "Switched to $1$"), false, 4000);
    return true;
  }

  function trackLang(id) {
    // Reading the site's caption layer or the picture: the track id left over
    // from before belongs to a track that is no longer on screen (an English
    // track tagged the OCR'd Chinese line "en", and pinyin hid itself). The
    // built-in picture reader knows its language; for the rest it is what the
    // lines themselves say (seenLang).
    if (typeof id !== "string" && pollTimer && !fileActive()) {
      if (settings.ocrEngine !== "ai" && ocrSupplying() && globalThis.DS_OCR && DS_OCR.langOfTess) {
        return langTag(DS_OCR.langOfTess(ocrLangNow()));
      }
      return langTag(seenLang);
    }
    const tid = typeof id === "string" ? id : cueTrackId;
    if (tid.indexOf("file:") === 0) {
      return langTag(tid.slice(tid.lastIndexOf("|") + 1));
    }
    try {
      return langTag(SITE.trackLang(tid));
    } catch (_e) { return ""; }
  }

  // The settings pane's font list asks "can this font draw the language of
  // the videos you watch?", so the original languages of recent videos are
  // remembered, on this machine only, newest first, five at most. One write
  // per new language, none for the same language again.
  let langSeenLast = "";
  function noteLangSeen(lang) {
    if (lang === langSeenLast) return;
    langSeenLast = lang;
    extCall(() => chrome.storage.local.get({ fontLangsSeen: [] }, (got) => {
      if (chrome.runtime.lastError) return;
      const cur = Array.isArray(got && got.fontLangsSeen) ? got.fontLangsSeen : [];
      if (cur[0] === lang) return;
      const next = [lang].concat(cur.filter((c) => c !== lang)).slice(0, 5);
      try { chrome.storage.local.set({ fontLangsSeen: next }); } catch (_e) { /* ignore */ }
    }));
  }

  function paintLineLangs() {
    if (!origEl || !transEl) return;
    // Only write when it changes: this runs on every settings change and on
    // every track switch, and an attribute write invalidates style.
    const o = trackLang();
    const oShown = thirdLangMode() ? langTag(settings.targetLang) : o;
    if (origEl.getAttribute("lang") !== oShown) {
      if (oShown) origEl.setAttribute("lang", oShown); else origEl.removeAttribute("lang");
    }
    // Remembered under the probe's key ("zh-Hans" is zh-CN there), so the
    // settings page finds it in its language table.
    if (o) {
      const key = self.YTDS_FONTS ? self.YTDS_FONTS.probeLang(o) : o;
      if (key) noteLangSeen(key);
    }
    // The translation line is in the language the reader chose. When the track
    // is already in that language the overlay shows one line carrying the
    // original text, and that line is still in the target language, which is
    // what makes it the same-language case, so there is nothing special here.
    const t = langTag(transLang());
    if (transEl.getAttribute("lang") !== t) {
      if (t) transEl.setAttribute("lang", t); else transEl.removeAttribute("lang");
    }
    paintRecall();
  }
  // Active recall (blurNative): the line in the reader's own language is
  // blurred until the pointer is over it. Whichever line that is: the
  // translation, or the original when an English video teaches Spanish.
  function paintRecall() {
    if (!origEl || !transEl) return;
    const own = settings.targetLang;
    for (const el of [origEl, transEl]) {
      const l = el.getAttribute("lang") || "";
      const on = !!settings.blurNative && !!settings.learnLang && !!l && !!own &&
        sameLangCode(l, own) && !sameLangCode(own, settings.learnLang);
      el.classList.toggle("ytds-recall", on);
    }
  }

  function learnIsTrans() {
    return !!settings.learnLang && !cueSameLang && !!cueTransLang &&
      sameLangCode(cueTransLang, settings.learnLang);
  }
  // Which line's settings (orig* or trans*) style this element right now.
  function stylePrefix(el) {
    return (el === origEl) !== learnIsTrans() ? "orig" : "trans";
  }

  // The sizes in the settings are pixels, so the same subtitle looked small in
  // full screen and crowded a little player. With autoSize on they are what a
  // player AUTO_SIZE_BASE pixels tall shows, and follow its height from there.
  const AUTO_SIZE_BASE = 600;
  let sizeObserver = null, sizeObserved = null, sizeScaleNow = 1;
  function sizeScale() {
    if (!settings.autoSize) return 1;
    const p = overlay && overlay.parentNode;
    const h = (p && p.clientHeight) || 0;
    return h ? Math.max(0.6, Math.min(2.5, h / AUTO_SIZE_BASE)) : 1;
  }
  function linePx(p) {
    return Math.round((Number(settings[p + "Size"]) || 22) * sizeScaleNow * 10) / 10 + "px";
  }
  function paintSizes() {
    for (const el of [origEl, transEl]) if (el) el.style.fontSize = linePx(stylePrefix(el));
  }
  function watchPlayerSize() {
    const p = overlay && settings.autoSize ? overlay.parentNode : null;
    if (sizeObserved !== p) {
      if (sizeObserver) { sizeObserver.disconnect(); sizeObserver = null; }
      sizeObserved = p;
      if (p) {
        sizeObserver = new ResizeObserver(() => {
          if (!overlay || sizeObserved !== overlay.parentNode) return;
          const k = sizeScale();
          if (Math.abs(k - sizeScaleNow) < 0.01) return;
          sizeScaleNow = k;
          paintSizes();
          applyPosition();
        });
        sizeObserver.observe(p);
      }
    }
    sizeScaleNow = sizeScale();
  }
  // The menu's minus and plus: both lines, the learning line first. It is the
  // one being read letter by letter (the other is the reader's own language),
  // so where it stood smaller, as it did out of the box, it catches up.
  // The popup has the same two buttons: keep popup.js stepBoth in step.
  function stepSizes(dir) {
    const clampSize = (v) => Math.max(RESIZE_MIN_PX, Math.min(RESIZE_MAX_PX, v));
    const own = clampSize((Number(settings.transSize) || 24) + 2 * dir);
    settings.origSize = Math.max(own, clampSize((Number(settings.origSize) || 22) + 2 * dir));
    settings.transSize = own;
    if (overlay) { paintSizes(); applyPosition(); }
    extCall(() => chrome.storage.sync.set({ origSize: settings.origSize, transSize: settings.transSize }));
  }

  function styleOverlay() {
    if (!overlay) return;
    watchPlayerSize();
    applySelectText();

    // spacing + order
    overlay.style.gap = (Number(settings.rowGap) || 0) + "px";
    // With the learning language as the TRANSLATION (subtitles in another
    // language), the two lines swap order and looks, so the learning line
    // always sits where, and looks how, it does over its own subtitles.
    const swap = learnIsTrans();
    if ((settings.order === "trans-top") !== swap) {
      overlay.style.flexDirection = "column";         // trans first (on top)
    } else {
      overlay.style.flexDirection = "column-reverse"; // orig first (on top)
    }

    ensureImportFont(settings.origFont);
    ensureImportFont(settings.transFont);
    for (const el of [origEl, transEl]) {
      const p = stylePrefix(el);
      el.style.fontFamily = fontStack(settings[p + "Font"]);
      el.style.fontSize = linePx(p);
      el.style.color = settings[p + "Color"];
      el.style.background = rgba(settings[p + "Bg"], settings[p + "BgOpacity"]);
      el.style.textShadow = outlineShadow(settings[p + "Stroke"], settings[p + "StrokeOpacity"]);
    }

    paintLineLangs();

    // per-line visibility
    origEl.style.display = settings.showOriginal ? "" : "none";
    transEl.style.display = settings.showTranslation ? "" : "none";

    applyPosition();
    updateEmptyState();
  }

  function removeOverlay() {
    if (dragSaveTimer) { clearTimeout(dragSaveTimer); dragSaveTimer = null; }
    dragging = false;
    if (liftObserver) { liftObserver.disconnect(); liftObserver = null; }
    if (liftRaf) { cancelAnimationFrame(liftRaf); liftRaf = 0; }
    controlsLift = 0;
    if (sizeObserver) { sizeObserver.disconnect(); sizeObserver = null; }
    sizeObserved = null;
    // An open word card, its voice and a half-done resize belong to this
    // overlay: left standing, wordCardHover stayed true across a navigation
    // and the next card never closed.
    try { hideWordCard(); } catch (_e) { /* not built yet */ }
    try { if (typeof stopWordAudio === "function") stopWordAudio(); } catch (_e) { /* ignore */ }
    resizing = null;
    if (overlay) { overlay.remove(); overlay = null; } // removes handle + its listeners
    origEl = null;
    transEl = null;
    handleEl = null;
  }

  // Hide the container only when there is no VISIBLE content. A line counts as
  // empty if its layer is turned off (showOriginal/showTranslation) OR it has
  // no text, so a disabled-but-non-empty layer does not keep the box open.
  function updateEmptyState() {
    if (!overlay) return;
    const oEmpty = !settings.showOriginal || !origEl.textContent;
    const tEmpty = !settings.showTranslation || !transEl.textContent;
    const empty = oEmpty && tEmpty;
    overlay.classList.toggle("ytds-empty", empty);
    // The moment there is something on screen is the moment the grip is worth
    // pointing at: before that there is no box to drag.
    if (!empty) { maybeHintHandle(); maybeHintMenu(); }
    // Synchronously, in the same task as the text change: leaving this to the
    // rAF in scheduleLift() let a taller line paint one frame outside the
    // player before being pulled back (measured 76px of overflow for a frame
    // at a large font size).
    clampCustomIntoView();
    scheduleLift();                // text height changed: re-check the bar gap
  }

  // Writing textContent replaces the node's children, which destroys any
  // Selection inside it: even when the string is identical. Three things
  // write these lines while a reader could be dragging across them: the "…"
  // placeholder 400ms in, the translation landing afterwards, and a late
  // per-cue reply. Selecting a line while the video played therefore lost the
  // selection twice before the words even settled. Hold the write instead;
  // the pending text is flushed when the selection collapses. Nothing about
  // the clock is touched: cueTick, the look-ahead and read-aloud all carry
  // on, only these two nodes stand still.
  let pendingOrig = null, pendingTrans = null;
  function selectionInside(el) {
    if (!settings.selectText || !el) return false;
    let s = null;
    try { s = window.getSelection(); } catch (_e) { return false; }
    if (!s || s.isCollapsed || !s.anchorNode) return false;
    return el.contains(s.anchorNode) || el.contains(s.focusNode);
  }

  // Every write of a line's text goes through here: Chinese lines get pinyin
  // (pinyin.js), everything else is plain text exactly as before.
  function writeLine(el, text, force) {
    // The same line written again (the cue loop repaints) must not rebuild
    // the word spans under the pointer: the hover card and the click on a
    // word both hold on to them.
    const modeKey = settings.pinyinMode + "|" + (settings.learnLang || "");
    if (!force && el.__dsRaw === text && el.__dsMode === modeKey) return;
    let keepIdx = -1;
    // A phrase card stands on a run of words: its first one is the node.
    const cardNode = wordCardFor && (wordCardFor.phrase ? wordCardFor.ws[0] : wordCardFor);
    if (cardNode && el.contains(cardNode)) {
      // A press on the card (to study, known) redraws the same line: the card
      // stays on the word it was opened for. A new line closes it.
      // The same text redrawn (a reading arriving, a word marked, a press on
      // the card) keeps the card on its word; a new line closes it.
      if (el.__dsRaw === text) keepIdx = [...el.querySelectorAll(".ytds-w")].indexOf(cardNode);
      if (keepIdx < 0) hideWordCard();
    }
    el.__dsMode = modeKey;
    if (globalThis.DS_PINYIN) DS_PINYIN.render(el, text, settings.pinyinMode, settings.learnLang);
    else { el.textContent = text; el.__dsRaw = text; }
    if (keepIdx >= 0 && wordCardFor && wordCardFor.phrase) {
      // The same words, redrawn: the phrase moves onto the new spans.
      const n = wordCardFor.ws.length;
      const ws = Array.from(el.querySelectorAll(".ytds-w")).slice(keepIdx, keepIdx + n);
      if (ws.length === n) wordCardFor.ws = ws; else hideWordCard();
    } else if (keepIdx >= 0) {
      const again = el.querySelectorAll(".ytds-w")[keepIdx];
      if (again && wordCardFor && again.dataset.w === wordCardFor.dataset.w) wordCardFor = again;
      else hideWordCard();
    }
  }
  // The known-word list changed (here or in another tab): redraw both lines
  // from their raw text so a word just marked loses its pinyin at once.
  function rewriteLines() {
    if (!overlay || !origEl || !transEl) return;
    for (const el of [origEl, transEl]) {
      if (el.__dsRaw != null && !selectionInside(el)) writeLine(el, el.__dsRaw, true);
    }
    updateEmptyState();
  }
  if (globalThis.DS_PINYIN) DS_PINYIN.onChange(rewriteLines);

  function setOriginal(text) {
    if (!ensureOverlay()) return;
    const src = text || "";
    origWant = src;
    let next = src;
    let waiting = false;
    if (src && thirdLangMode()) {
      // Third-language subtitles: this line carries the reader's own language,
      // translated from the same subtitle. Until it lands the source shows,
      // dimmed, so it reads as "on its way" rather than as the answer.
      const hit = nativeCache.get(nativeKey(src));
      if (hit) next = hit;
      else {
        waiting = true;
        // Asked a moment later on purpose: the learning line is the one being
        // studied, so its request goes into the queue first (both are urgent,
        // the queue is first come first served).
        const scraped = !!pollTimer;
        const ask = () => {
          if (origWant !== src) return;
          nativeTranslate(src, true, (tr) => {
            if (tr && scraped) fbRemember(src, tr, settings.targetLang);
            if (origWant !== src || !overlay || !origEl) return;
            if (tr && thirdLangMode()) paintOriginal(tr);
            else origEl.classList.remove("ytds-wait");
          }, scraped ? fbContext(src, settings.targetLang) : nativeContextBefore(activeCueIdx));
        };
        // Lines read off the screen: the learning line's own request waits for
        // the caption to settle (scheduleTranslate), so this one does too.
        if (scraped) setTimeout(ask, settleMs() + 20); else queueMicrotask(ask);
      }
    }
    paintOriginal(next, waiting);
  }
  function paintOriginal(next, waiting) {
    if (origEl) origEl.classList.toggle("ytds-wait", !!waiting);
    if (selectionInside(origEl)) { pendingOrig = next; return; }
    pendingOrig = null;
    writeLine(origEl, next);
    updateEmptyState();
  }

  // ---- third-language subtitles ----------------------------------------------
  // Subtitles in neither the learning language nor the reader's own (only
  // English, learning Chinese, reading Greek). The learning line is the
  // translation, as before; the other line shows the reader's own language,
  // translated from the same subtitle, instead of the English (thirdLine
  // "native", the default; "original" keeps the subtitle text).
  const nativeCache = new Map();          // "lang|text" -> translation
  const nativeWaiting = new Map();        // "lang|text" -> [callbacks]
  let origWant = "";                      // source text the original line stands for
  function thirdLangMode() {
    return settings.thirdLine !== "original" && thirdLangCase();
  }
  // The situation itself, whatever the switch says: the player menu offers
  // its checkbox only then, since anywhere else it would do nothing.
  function thirdLangCase() {
    if (!settings.learnLang) return false;
    if (cueSameLang || !learnIsTrans()) return false;
    // The picture is shown as read: no third line. The site's own caption
    // layer is subtitles like any other, once its language is known.
    const scraped = pollTimer && !fileActive();
    if (scraped && ocrSupplying()) return false;
    const tl = scraped ? seenLang : trackLang();
    if (!tl || sameLangCode(tl, settings.targetLang)) return false;
    return !sameLangCode(settings.learnLang, settings.targetLang);
  }
  function nativeKey(text) { return settings.targetLang + "|" + text; }
  // The reader's own line in third-language mode gets the same rolling
  // context: the lines before cue idx, with the translations already in hand.
  function nativeContextBefore(idx) {
    if (settings.engine !== "byo" || !cueList || !(idx > 0)) return undefined;
    const out = [];
    let prev = null, after = cueList[idx] ? cueList[idx].start : 0;
    for (let i = idx - 1; i >= 0 && out.length < CTX_LINES; i--) {
      const c = cueList[i];
      if (!c || !c.text) continue;
      if (after - (c.start + (c.dur || 0)) > CTX_GAP_MS) break;
      after = c.start;
      const sp = displaySpanAt(i);
      const x = sp ? sp.text : c.text;
      if (x === prev) continue;
      prev = x;
      const t = nativeCache.get(nativeKey(x));
      out.unshift(t ? { s: x, t } : { s: x });
    }
    return out.length ? out : undefined;
  }
  function nativeTranslate(text, urgent, cb, context) {
    const key = nativeKey(text);
    if (nativeCache.has(key)) { if (cb) cb(nativeCache.get(key)); return; }
    if (nativeWaiting.has(key)) { if (cb) nativeWaiting.get(key).push(cb); return; }
    nativeWaiting.set(key, cb ? [cb] : []);
    const sent = extCall(() => chrome.runtime.sendMessage(
      { type: "translate", text, targetLang: settings.targetLang, urgent: !!urgent, context }, (resp) => {
        void chrome.runtime.lastError;
        const tr = resp && resp.ok && resp.translated ? String(resp.translated).trim() : "";
        const cbs = nativeWaiting.get(key) || [];
        nativeWaiting.delete(key);
        if (tr) {
          nativeCache.set(key, tr);
          if (nativeCache.size > 600) nativeCache.delete(nativeCache.keys().next().value);
        }
        for (const f of cbs) { try { f(tr); } catch (_e) { /* ignore */ } }
      }));
    if (!sent) {
      const cbs = nativeWaiting.get(key) || [];
      nativeWaiting.delete(key);
      for (const f of cbs) { try { f(""); } catch (_e) { /* ignore */ } }
    }
  }
  // The lines ahead, so the reader's line is usually ready when it shows.
  // Asked in chunks of NATIVE_CHUNK lines in one go, whenever fewer than
  // NATIVE_LOW are left in hand: the worker sends same-language jobs queued
  // together as one request, so this is fewer requests (and, with an AI model,
  // one prompt overhead instead of a dozen) for the same lines. Nothing is
  // asked that the viewer would not reach anyway, unless they skip ahead.
  const NATIVE_CHUNK = 12, NATIVE_LOW = 4;
  let nativeAhead = -1, nativeAheadList = null;
  function prefetchNative(idx) {
    if (!cueList || !thirdLangMode()) return;
    if (nativeAheadList !== cueList || nativeAhead < idx || nativeAhead > idx + NATIVE_CHUNK * 2) {
      nativeAheadList = cueList;
      nativeAhead = idx - 1;                    // new track or a seek: from this line on
    }
    if (nativeAhead - idx > NATIVE_LOW) return;
    // The line on screen rides in the chunk (first line, or after a seek):
    // then the chunk goes on the urgent lane, right behind the learning line.
    const urgent = nativeAhead < idx;
    const end = Math.min(cueList.length - 1, nativeAhead + NATIVE_CHUNK);
    const texts = [];
    // What the line will ask for: the span's text where the line shows a
    // span (auto-captions), else the cue's. Asking for the cue alone there
    // missed the cache every time and the line came late.
    for (let i = nativeAhead + 1; i <= end; i++) {
      const c = cueList[i];
      const sp = displaySpanAt(i);
      const x = sp ? sp.text : c && c.text;
      if (x && texts[texts.length - 1] !== x) texts.push(x);
    }
    const ctx = nativeContextBefore(nativeAhead + 1);
    nativeAhead = end;
    nativeBatch(texts, urgent, ctx);
  }
  // The free engine sends ONE line per request, 1.2 seconds apart, so a
  // dozen lines asked one by one held its queue for fifteen seconds while the
  // learning line waited behind them (measured on a stub Netflix page: the
  // reader's line arrived after its subtitle had gone). Here the chunk goes as
  // one text, a line per row, and comes back split. With an AI model the
  // worker already sends neighbouring lines together, so each goes alone.
  // A reply whose rows do not match one for one is not guessed at: the lines
  // are then asked again one by one when they show.
  const NATIVE_BATCH_CHARS = 700;
  function nativeBatch(texts, urgent, ctx) {
    const want = [...new Set(texts)].filter((x) => x &&
      !nativeCache.has(nativeKey(x)) && !nativeWaiting.has(nativeKey(x)));
    if (!want.length) return;
    if (settings.engine === "byo" || want.length === 1) {
      want.forEach((x, i) => nativeTranslate(x, !!urgent && i === 0, null, i === 0 ? ctx : undefined));
      return;
    }
    let chunk = [], chars = 0;
    let first = !!urgent;
    const flush = () => { if (chunk.length) nativeBatchSend(chunk, first); first = false; chunk = []; chars = 0; };
    for (const x of want) {
      if (chars + x.length > NATIVE_BATCH_CHARS) flush();
      chunk.push(x); chars += x.length + 1;
    }
    flush();
  }
  function nativeBatchSend(want, urgent) {
    const lang = settings.targetLang;
    const keys = want.map(nativeKey);
    for (const k of keys) nativeWaiting.set(k, []);
    const text = want.map((x) => x.replace(/\s*\n\s*/g, " ")).join("\n");
    const settle = (rows) => {
      want.forEach((x, i) => {
        const cbs = nativeWaiting.get(keys[i]) || [];
        nativeWaiting.delete(keys[i]);
        if (rows) {
          nativeCache.set(keys[i], rows[i]);
          for (const f of cbs) { try { f(rows[i]); } catch (_e) { /* ignore */ } }
        } else if (cbs.length && lang === settings.targetLang) {
          // Someone is already looking at this line: ask for it alone, now.
          nativeTranslate(x, true, (tr) => { for (const f of cbs) { try { f(tr); } catch (_e) { /* ignore */ } } });
        } else {
          for (const f of cbs) { try { f(""); } catch (_e) { /* ignore */ } }
        }
      });
      while (nativeCache.size > 600) nativeCache.delete(nativeCache.keys().next().value);
    };
    const sent = extCall(() => chrome.runtime.sendMessage(
      { type: "translate", text, targetLang: lang, urgent: !!urgent }, (resp) => {
        void chrome.runtime.lastError;
        const tr = resp && resp.ok && resp.translated ? String(resp.translated) : "";
        const rows = tr.split("\n").map((x) => x.trim());
        settle(rows.length === want.length && rows.every(Boolean) ? rows : null);
      }));
    if (!sent) settle(null);
  }

  function clearPairHold() {
    if (pairSyncTimer) { clearTimeout(pairSyncTimer); pairSyncTimer = 0; }
    pairHoldOrig = null;
  }
  function flushPairHold(showEllipsis) {
    if (pairSyncTimer) { clearTimeout(pairSyncTimer); pairSyncTimer = 0; }
    if (pairHoldOrig === null) return;
    const held = pairHoldOrig;
    pairHoldOrig = null;
    setOriginal(held);
    if (showEllipsis) setTranslation("…", "");
  }
  function armPairHold(origText) {
    clearPairHold();
    pairHoldOrig = origText;
    pairSyncTimer = setTimeout(() => flushPairHold(true), PAIR_SYNC_MS);
  }
  function hasCachedTrans(idx) {
    if (transCache.has(cueVideoId + " " + idx)) return true;
    const g = (cueToGroup && cueToGroup[idx] != null) ? cueToGroup[idx] : -1;
    return g >= 0 && transCache.has(groupKey(g));
  }

  function setTranslation(text, forSource) {
    if (!ensureOverlay()) return;
    const next = text || "";
    if (pairHoldOrig !== null && next && next !== "…") {
      const held = pairHoldOrig;
      clearPairHold();
      setOriginal(held);
    }
    transEl.classList.toggle("ytds-wait", next === "…");
    if (arguments.length > 1) lastTransSource = forSource || "";
    if (selectionInside(transEl)) { pendingTrans = next; return; }
    pendingTrans = null;
    writeLine(transEl, next);
    updateEmptyState();
  }

  // An advert, a track switch or a torn-down overlay must not be held back by
  // a selection: the hold exists for late TRANSLATIONS, and holding the BLANK
  // kept the previous sentence painted over an ad for as long as the viewer's
  // selection lived: the exact bug the ad branch was written to prevent.
  function forceBlankLines() {
    pendingOrig = null;
    pendingTrans = null;
    if (!overlay) return;
    writeLine(origEl, "");
    writeLine(transEl, "");
    lastTransSource = "";
    updateEmptyState();
  }

  // The selection let go: catch the lines up with whatever they missed.
  function flushHeldLines() {
    if (!overlay) return;
    if (pendingOrig !== null && !selectionInside(origEl)) {
      writeLine(origEl, pendingOrig); pendingOrig = null;
    }
    if (pendingTrans !== null && !selectionInside(transEl)) {
      writeLine(transEl, pendingTrans); pendingTrans = null;
    }
    updateEmptyState();
  }
  document.addEventListener("selectionchange", flushHeldLines);

  // ---- selecting subtitle text --------------------------------------------
  // The overlay is a CHILD of #movie_player, not a layer under it, so the
  // moment a line accepts the pointer its events bubble straight up to the
  // player and YouTube pauses the video on the click. mousedown is stopped
  // (never prevented: preventing it is what starts a selection) and so is
  // contextmenu, or right-click-copy would open YouTube's menu instead of the
  // browser's.
  //
  // The stray click is the other half: press on a line, drag off it, release
  // over the picture, and the click event fires on their nearest common
  // ancestor: the player. One click, eaten in the capture phase, only when a
  // press on a line started it.
  // Two flags, two lifetimes. selectGesture lives from a press on a line to
  // ITS OWN mouseup, and several real gestures end without any click at all
  // (ctrl-click opening a context menu, a press dragged out of the window),
  // which left the old single flag armed until it ate the viewer's next
  // honest click on the player. The mouseup decides whether the ONE click
  // that may follow it is a stray (released off the line) and arms
  // strayClickArmed for exactly that click.
  let selectGesture = false;
  // Phrase lookup state (see "phrase lookup" below).
  let phraseFrom = null, phraseMarked = false, phrasePinned = false;
  let strayClickArmed = false;
  // A Chinese word (pinyin.js wraps each in .ytds-w) no longer reacts to a
  // plain click: marking it known (or "to study") happens only through the
  // buttons on its hover card, so a stray click while watching changes
  // nothing. The click is still the word's alone and must not reach the
  // player (play/pause).
  function wordAt(e) {
    const w = e.target && e.target.closest && e.target.closest(".ytds-w");
    return w && overlay && overlay.contains(w) ? w : null;
  }
  function onWordClick(e) {
    if (!wordAt(e)) return;
    e.stopPropagation();
    e.preventDefault();
  }
  // ---- word card ------------------------------------------------------------
  // Hovering a word of a Chinese line shows it large with its pinyin and its
  // meaning in the reader's OWN language (targetLang, "My language"), through
  // the same translation engine the subtitles use. Its buttons say the word
  // and mark it "to study" or known (a plain click on the word does nothing).
  let wordCardEl = null, wordCardTimer = 0, wordCardFor = null;
  // One number per opened card. Lookups answer the card they were asked for
  // by this number, not by the word's element: a line rewritten under an open
  // card (a reading arriving, a word marked) puts a new element in place of
  // the old one, and every answer checked against the old element was thrown
  // away, leaving "…" on the card for good.
  let wordCardSeq = 0;
  const wordTrCache = new Map();               // "word|lang" -> translation
  function wordTranslate(word, cb) {
    const lang = settings.targetLang;
    const key = word + "|" + lang;
    if (wordTrCache.has(key)) { cb(wordTrCache.get(key)); return; }
    const sent = extCall(() => chrome.runtime.sendMessage(
      { type: "translate", text: word, targetLang: lang, urgent: true }, (resp) => {
        if (chrome.runtime.lastError) { cb(""); return; }
        const tr = resp && resp.ok && resp.translated ? String(resp.translated).trim() : "";
        if (tr) {
          wordTrCache.set(key, tr);
          if (wordTrCache.size > 400) wordTrCache.delete(wordTrCache.keys().next().value);
        }
        cb(tr);
      }));
    if (!sent) cb("");
  }
  function onWordOver(e) {
    if (phraseFrom) { phraseOver(e); return; }
    if (selectGesture) return;               // selecting text, not reading a word
    if (phrasePinned) return;                // a phrase card stays until dismissed
    const w = wordAt(e);
    if (w) clearTimeout(wordCardHideTimer);
    if (!w || w === wordCardFor) return;
    clearTimeout(wordCardTimer);
    wordCardTimer = setTimeout(() => showWordCard(w), 220);
  }
  // Leaving the word starts a short grace: long enough to cross the gap onto
  // the card (its buttons: say it again, to study, known), short enough that
  // the card does not linger over the picture.
  let wordCardHideTimer = 0, wordCardHover = false;
  const WORD_CARD_GRACE_MS = 260;
  function onWordOut(e) {
    const w = wordAt(e);
    if (!w) return;
    if (e.relatedTarget && w.contains(e.relatedTarget)) return;
    clearTimeout(wordCardTimer);
    if (e.relatedTarget && wordCardEl && wordCardEl.contains(e.relatedTarget)) return;
    scheduleHideWordCard();
  }
  function scheduleHideWordCard() {
    if (phrasePinned) return;
    clearTimeout(wordCardHideTimer);
    wordCardHideTimer = setTimeout(() => { if (!wordCardHover) hideWordCard(); }, WORD_CARD_GRACE_MS);
  }
  function makeWordCard() {
    const el = document.createElement("div");
    el.className = "ytds-wordcard";
    // The card's presses are the card's: never the player's play/pause.
    for (const ev of ["mousedown", "mouseup", "click", "dblclick", "pointerdown", "pointerup"]) {
      el.addEventListener(ev, (e) => e.stopPropagation());
    }
    el.addEventListener("mouseenter", () => { wordCardHover = true; clearTimeout(wordCardHideTimer); });
    el.addEventListener("mouseleave", (e) => {
      wordCardHover = false;
      if (e.relatedTarget && wordCardFor && wordCardFor.contains(e.relatedTarget)) return;
      scheduleHideWordCard();
    });
    return el;
  }
  const WC_SVG = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"';
  const WC_ICON = {
    say: '<svg ' + WC_SVG + '><path d="M4.5 10v4h3l4.5 3.8V6.2L7.5 10h-3z"/><path d="M15.2 9.6a3.6 3.6 0 0 1 0 4.8M17.6 7.6a6.6 6.6 0 0 1 0 8.8"/></svg>',
    star: '<svg ' + WC_SVG + '><path d="M12 3.8l2.5 5.2 5.7.7-4.2 3.9 1.1 5.6L12 16.4l-5.1 2.8 1.1-5.6-4.2-3.9 5.7-.7z"/></svg>',
    known: '<svg ' + WC_SVG + '><path d="M5 12.5l4.2 4.2L19 7"/></svg>'
  };
  // The whole card goes to the Thesaurus with the word (built and kept by the
  // service worker in storage.local wordCards).
  function saveWordCard(word, l, py) {
    extCall(() => chrome.runtime.sendMessage({ type: "wordCardSave", word: DS_PINYIN.keyOf ? DS_PINYIN.keyOf(word) : word,
      lang: l, targetLang: settings.targetLang, py: py || "" }, () => { void chrome.runtime.lastError; }));
  }
  function wordMeta(w) {
    const word = w.dataset.w;
    return Object.assign({ tr: wordTrCache.get(word + "|" + settings.targetLang) || "", lang: settings.targetLang,
      l: wordLangOf(w), py: w.dataset.py || "" }, wordSource(w));
  }
  // Sentence mining: where the word was met. The line it stands in, the other
  // line (its translation), and the video at that moment, so the Thesaurus
  // and the Anki card show the real sentence with a link back to it.
  function lineText(el) {
    if (!el) return "";
    const raw = el.__dsRaw != null ? el.__dsRaw : el.textContent;
    return String(raw || "").replace(/\s+/g, " ").trim().slice(0, 300);
  }
  function wordSource(w) {
    const out = {};
    try {
      const node = w.node || w;              // a phrase stands on its first word
      const own = origEl && origEl.contains(node) ? origEl : transEl && transEl.contains(node) ? transEl : null;
      if (!own) return out;
      out.sent = lineText(own);
      // A line still on its way shows "…": that is not its translation.
      const otherEl = own === origEl ? transEl : origEl;
      const other = otherEl && !otherEl.classList.contains("ytds-wait") ? lineText(otherEl) : "";
      if (other && other !== out.sent && !/^[.…\s]*$/.test(other)) out.sentTr = other;
      const v = getVideo();
      const at = v && isFinite(v.currentTime) ? Math.max(0, Math.floor(v.currentTime)) : -1;
      const href = SITE.canonicalHref ? SITE.canonicalHref() : location.origin + location.pathname;
      if (href) out.src = at >= 0 ? href + (href.indexOf("?") >= 0 ? "&" : "?") + "t=" + at : href;
      if (at >= 0) out.at = at;
      const title = SITE.videoTitle ? String(SITE.videoTitle() || "").trim() : "";
      if (title) out.vt = title.slice(0, 160);
    } catch (_e) { /* a page without a player: the word alone */ }
    return out;
  }
  function wcActions(w) {
    const word = w.dataset.w;
    const row = wcEl("div", "ytds-wc-actions");
    const mk = (cls, icon, label) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ytds-wc-btn " + cls;
      b.innerHTML = icon;
      const sp = wcEl("span", "", label);
      b.appendChild(sp);
      return b;
    };
    const say = mk("ytds-wc-say", WC_ICON.say, t("wordCardSay", "Say it"));
    say.addEventListener("click", () => speakWord(word, wordLangOf(w)));
    const star = mk("ytds-wc-star", WC_ICON.star, t("wordCardStudy", "To study"));
    const knownB = mk("ytds-wc-knownb", WC_ICON.known, t("wordCardKnownBtn", "Known"));
    const paint = () => {
      const st = DS_PINYIN.isStudy && DS_PINYIN.isStudy(word), kn = DS_PINYIN.isKnown(word);
      star.setAttribute("aria-pressed", st ? "true" : "false");
      knownB.setAttribute("aria-pressed", kn ? "true" : "false");
    };
    star.addEventListener("click", () => {
      if (!DS_PINYIN.setStudy) return;
      const on = !DS_PINYIN.isStudy(word);
      const meta = wordMeta(w);
      DS_PINYIN.setStudy(word, on, on ? meta : null);
      if (on) saveWordCard(word, meta.l, meta.py);
      if (on && !meta.tr) wordTranslate(word, (t2) => {
        if (t2 && DS_PINYIN.isStudy(word)) DS_PINYIN.setStudy(word, true, Object.assign(meta, { tr: t2 }));
      });
      setTimeout(paint, 0);
    });
    knownB.addEventListener("click", () => {
      const on = !DS_PINYIN.isKnown(word);
      const meta = wordMeta(w);
      DS_PINYIN.setKnown(word, on, on ? meta : null);
      if (on) saveWordCard(word, meta.l, meta.py);
      setTimeout(paint, 0);
    });
    paint();
    row.append(say, star, knownB);
    return row;
  }
  // Pause while reading a word card (cardPause): the video stops when a card
  // opens on a playing video and goes on when the card closes, unless the
  // reader paused or played it in between. A card that opens again within a
  // moment (moving to the next word) keeps it paused.
  let cardPausedVideo = null, cardResumeTimer = 0;
  function onCardVideoPlay() { cardPausedVideo = null; }
  function cardPause() {
    clearTimeout(cardResumeTimer);
    if (!settings.cardPause || cardPausedVideo) return;
    const v = getVideo();
    if (!v || v.paused || v.ended) return;
    try { v.pause(); } catch (_e) { return; }
    cardPausedVideo = v;
    // Listen only after our own pause has been reported, so it is the
    // reader's play that clears the claim, not a late echo.
    setTimeout(() => { if (cardPausedVideo === v) v.addEventListener("play", onCardVideoPlay, { once: true }); }, 0);
  }
  function cardResume() {
    clearTimeout(cardResumeTimer);
    const v = cardPausedVideo;
    if (!v) return;
    cardResumeTimer = setTimeout(() => {
      if (cardPausedVideo !== v) return;
      cardPausedVideo = null;
      v.removeEventListener("play", onCardVideoPlay);
      if (v.isConnected && v.paused && !v.ended) v.play().catch(() => {});
    }, 250);
  }
  function hideWordCard() {
    phrasePinned = false;
    cardResume();
    clearTimeout(wordCardTimer);
    clearTimeout(wordCardHideTimer);
    wordCardHover = false;
    clearTimeout(wordSpeakTimer);
    wordCardFor = null;
    wordCardSeq++;
    if (wordCardEl) wordCardEl.remove();
  }
  // Dictionary side of the card (bundled CC-CEDICT + Make Me a Hanzi, looked
  // up by the service worker): readings and senses for the word, then every
  // character with its meaning, its components and an etymology hint, for
  // remembering the character, not only reading it.
  const wordDictCache = new Map();             // word -> lookup result
  function wordDict(word, cb) {
    if (wordDictCache.has(word)) { cb(wordDictCache.get(word)); return; }
    const sent = extCall(() => chrome.runtime.sendMessage({ type: "dictLookup", word }, (resp) => {
      if (chrome.runtime.lastError || !resp || !resp.ok) { cb(null); return; }
      wordDictCache.set(word, resp);
      if (wordDictCache.size > 300) wordDictCache.delete(wordDictCache.keys().next().value);
      cb(resp);
    }));
    if (!sent) cb(null);
  }
  // CC-CEDICT cross-references: 門|门[men2] -> 门, 暗[an4] -> 暗.
  function cleanDef(d) {
    return String(d || "").replace(/(?:[^\s|\[\],;]+\|)?([^\s|\[\],;]+)\[[^\]]*\]/g, "$1").trim();
  }
  // Senses worth a line: no classifier notes (kept apart as the measure word),
  // no "surname X" while the character has real senses too.
  function wcSenses(entries, maxReadings, maxDefs) {
    const out = [];
    const common = entries.filter((e) => !e.defs.every((d) => /^surname /i.test(d)));
    for (const e of (common.length ? common : entries).slice(0, maxReadings)) {
      const mw = [];
      const defs = [];
      for (const d of e.defs) {
        if (/^CL:/.test(d)) { mw.push(cleanDef(d.slice(3)).replace(/,/g, "、")); continue; }
        if (/^surname /i.test(d) && e.defs.length > 1) continue;
        defs.push(cleanDef(d));
      }
      if (!defs.length) continue;
      out.push({ py: e.py, text: defs.slice(0, maxDefs).join("; ") + (defs.length > maxDefs ? "; …" : ""), mw: mw.join("、") });
    }
    return out;
  }
  function wcEl(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  // Readings matching the subtitle's own pinyin (pinyin-pro reads in context:
  // 吗 in a question is "ma", not the dictionary's first "má") come first.
  function wcByReading(entries, py) {
    const want = String(py || "").toLowerCase().replace(/\s+/g, " ").trim();
    if (!want) return entries;
    const norm = (e) => String(e.py).toLowerCase();
    return entries.slice().sort((a, b) => (norm(b) === want) - (norm(a) === want));
  }
  function wcRenderDict(box, d, word, ctxPy) {
    box.textContent = "";
    if (!d) return;
    const headPy = !d.head || d.head === word ? ctxPy : "";
    const senses = wcSenses(wcByReading(d.entries || [], headPy), 3, 4);
    if (senses.length) {
      if (d.head && d.head !== word) box.appendChild(wcEl("div", "ytds-wc-head", d.head));
      for (const sn of senses) {
        const row = wcEl("div", "ytds-wc-sense");
        row.append(wcEl("span", "ytds-wc-spy", sn.py), wcEl("span", "", sn.text));
        if (sn.mw) row.appendChild(wcEl("span", "ytds-wc-mw", " · " + t("wordCardMW", "measure word") + " " + sn.mw));
        box.appendChild(row);
      }
    }
    const chars = d.chars || [];
    const single = chars.length === 1 && [...word].length === 1;
    // The reading each character has IN this word: 行 is háng in 银行 and xíng
    // in 行走. Taken from the word's own pinyin, syllable by syllable.
    const sylFor = new Map();
    const headChars = [...(d.head || word)];
    const e0 = senses[0] || (d.entries || [])[0];
    let syls = String(ctxPy || "").toLowerCase().split(/\s+/).filter(Boolean);
    if (syls.length !== [...word].length) syls = [];
    else if (d.head && d.head !== word) syls = syls.slice(0, [...d.head].length);
    if (syls.length !== headChars.length) syls = e0 ? String(e0.py).toLowerCase().split(/\s+/) : [];
    if (syls.length === headChars.length) headChars.forEach((ch, i) => { if (!sylFor.has(ch)) sylFor.set(ch, syls[i]); });
    if (chars.length && (senses.length || !single)) box.appendChild(wcEl("div", "ytds-wc-sep"));
    for (const c of chars) {
      if (single && !(c.parts || []).length) continue;
      const row = wcEl("div", "ytds-wc-char");
      if (!single) {
        const top = wcEl("div", "ytds-wc-ctop");
        const want = sylFor.get(c.c);
        const rs = (c.readings || []).slice();
        if (want) rs.sort((a, b) => (String(b.py).toLowerCase() === want) - (String(a.py).toLowerCase() === want));
        const cs = wcSenses(rs, 1, 3)[0];
        const glyph = wcEl("span", "ytds-wc-cz", c.c);
        glyph.lang = "zh";
        top.append(glyph, wcEl("span", "ytds-wc-spy", cs ? cs.py : ""),
          wcEl("span", "", cs ? cs.text : (c.info && c.info.def) || ""));
        row.appendChild(top);
      }
      const info = c.info;
      const parts = c.parts || [];
      if (parts.length) {
        const et = info && info.etym;
        const line = wcEl("div", "ytds-wc-parts");
        parts.forEach((p, i) => {
          if (i) line.appendChild(document.createTextNode(" + "));
          const g = wcEl("span", "ytds-wc-pz", p.c);
          g.lang = "zh";
          line.appendChild(g);
          let role = "";
          if (et && et.type === "pictophonetic") {
            if (p.c === et.semantic) role = t("wordCardMeaning", "meaning");
            else if (p.c === et.phonetic) role = t("wordCardSound", "sound") + (p.py ? " " + p.py : "");
          }
          const gloss = [p.def, role && "(" + role + ")"].filter(Boolean).join(" ");
          if (gloss) line.appendChild(document.createTextNode(" " + gloss));
        });
        row.appendChild(line);
        if (et && et.hint && et.type !== "pictophonetic") row.appendChild(wcEl("div", "ytds-wc-ety", et.hint));
      }
      box.appendChild(row);
    }
  }
  function placeWordCard(w) {
    if (!wordCardEl || !overlay || !w.isConnected) return;
    const wr = w.getBoundingClientRect(), or = overlay.getBoundingClientRect();
    const player = getPlayer();
    const pr = player ? player.getBoundingClientRect() : null;
    // The room the card may use: the player, cut to the part of it that is in
    // the window. A page scrolled down leaves the top of the player above the
    // window, and a card placed there could not be read or scrolled to.
    const de = document.documentElement;
    const vw = (de && de.clientWidth) || innerWidth, vh = (de && de.clientHeight) || innerHeight;
    const M = 6, GAP = 10;
    const boxT = Math.max(pr ? pr.top : 0, 0) + M;
    const boxB = Math.min(pr ? pr.bottom : vh, vh) - M;
    const boxL = Math.max(pr ? pr.left : 0, 0) + M;
    const boxR = Math.min(pr ? pr.right : vw, vw) - M;
    const above = wr.top - GAP - boxT;
    const below = boxB - (wr.bottom + GAP);
    // Its own height first (the stylesheet's cap still applies), then the
    // side: above the word when it fits there, else below when it fits there,
    // else the roomier side with the card cut to that room, scrolling inside.
    wordCardEl.style.maxHeight = "";
    const h = wordCardEl.offsetHeight;
    const down = h <= above ? false : h <= below ? true : below > above;
    const room = Math.floor(Math.max(down ? below : above, 0));
    if (h > room) {
      const cs = getComputedStyle(wordCardEl);
      const edge = cs.boxSizing === "border-box" ? 0 : (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) +
        (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
      wordCardEl.style.maxHeight = Math.max(room - edge, 60) + "px";
    }
    if (down) {
      wordCardEl.style.bottom = "auto";
      wordCardEl.style.top = Math.round(wr.bottom - or.top + GAP) + "px";
    } else {
      wordCardEl.style.top = "auto";
      wordCardEl.style.bottom = Math.round(or.bottom - wr.top + GAP) + "px";
    }
    // Centred on the word, but kept inside that same room sideways.
    const half = wordCardEl.offsetWidth / 2;
    let cx = wr.left + wr.width / 2;
    cx = boxR - boxL < half * 2 ? (boxL + boxR) / 2 : Math.min(Math.max(cx, boxL + half), boxR - half);
    wordCardEl.style.left = Math.round(cx - or.left) + "px";
  }
  // Words of any other learning language: reading, meaning in my language and
  // the dictionary senses, from the worker (free endpoint, or the AI model).
  const wordInfoCache = new Map();
  function wordInfoFor(word, lang, cb) {
    const key = lang + "|" + settings.targetLang + "|" + word;
    if (wordInfoCache.has(key)) { cb(wordInfoCache.get(key)); return; }
    const sent = extCall(() => chrome.runtime.sendMessage(
      { type: "wordInfo", word, lang, targetLang: settings.targetLang }, (resp) => {
        if (chrome.runtime.lastError || !resp || !resp.ok) { cb(null); return; }
        wordInfoCache.set(key, resp);
        if (wordInfoCache.size > 400) wordInfoCache.delete(wordInfoCache.keys().next().value);
        cb(resp);
      }));
    if (!sent) cb(null);
  }
  function showWordCardGeneric(w) {
    const word = w.dataset.w, lang = w.dataset.l;
    const seq = ++wordCardSeq;
    const live = () => seq === wordCardSeq && !!wordCardFor;
    wordCardEl.textContent = "";
    // A right-to-left language reads right-to-left even when the word starts
    // with a digit or a Latin letter ("auto" would then pick left-to-right).
    wordCardEl.dir = globalThis.DS_TRANSLIT && DS_TRANSLIT.isRtl && DS_TRANSLIT.isRtl(lang) ? "rtl" : "auto";
    const top = wcEl("div", "ytds-wc-top");
    const hz = wcEl("span", "ytds-wc-hz ytds-wc-word", word);
    hz.lang = lang;
    hz.dir = "auto";
    const off = globalThis.DS_TRANSLIT ? DS_TRANSLIT.romanize(word, lang) : "";
    const py = wcEl("span", "ytds-wc-py", w.dataset.py || off || "");
    top.append(hz, py);
    const tr = wcEl("div", "ytds-wc-tr", "…");
    const dict = wcEl("div", "ytds-wc-dict");
    wordCardEl.append(top, tr, dict, wcActions(w));
    overlay.appendChild(wordCardEl);
    placeWordCard(w);
    wordInfoFor(word, lang, (info) => {
      if (!live()) return;
      if (!info) { tr.textContent = ""; placeWordCard(wordCardFor); return; }
      if (!py.textContent && info.roman && info.roman !== word) py.textContent = info.roman;
      tr.textContent = info.tr && info.tr.toLowerCase() !== word.toLowerCase() ? info.tr : "";
      dict.textContent = "";
      for (const sn of (info.senses || []).slice(0, 3)) {
        const row = wcEl("div", "ytds-wc-sense");
        row.append(wcEl("span", "ytds-wc-spy", sn.pos), wcEl("span", "", sn.terms.join(", ")));
        dict.appendChild(row);
      }
      if (info.example) dict.appendChild(wcEl("div", "ytds-wc-ety", info.example));
      if (info.tr) wordTrCache.set(word + "|" + settings.targetLang, info.tr);
      placeWordCard(wordCardFor);
    });
  }
  // ---- hover pronunciation ---------------------------------------------------
  // The word is said once the pointer rests on it a little longer than the
  // card needs, so sweeping across a line stays silent. A line Spoken
  // Captions is saying right now is never cut off for a word.
  let wordSpeakTimer = 0, wordAudio = null, wordAudioUrl = "";
  // Each hover asks once; a reply that comes back after a newer hover (or
  // after the card closed) is dropped. wordUtter is the browser utterance a
  // hover started, so a second hover may cut its own word but never a line
  // Spoken Captions is saying.
  let wordSpeakSeq = 0, wordUtter = null;
  const WORD_SPEAK_DWELL_MS = 280;
  function wordLangOf(w) {
    if (w.dataset.l) return w.dataset.l;
    return settings.learnLang && /^(zh|yue)/.test(settings.learnLang) ? settings.learnLang : "zh-CN";
  }
  function stopWordAudio() {
    wordSpeakSeq++;
    if (wordAudio) { try { wordAudio.pause(); } catch (_e) { /* ignore */ } wordAudio = null; }
    if (wordAudioUrl) { URL.revokeObjectURL(wordAudioUrl); wordAudioUrl = ""; }
  }
  function speakWordBrowser(word, lang, voiceName) {
    const synth = window.speechSynthesis;
    if (!synth || typeof SpeechSynthesisUtterance !== "function") return;
    // Spoken Captions on the browser's voices: its line has the speaker.
    if (settings.ttsEnabled && (synth.speaking || synth.pending) && !wordUtter) return;
    try {
      synth.cancel();
      synth.resume();               // a paused engine stays paused after cancel()
      const u = new SpeechSynthesisUtterance(word);
      wordUtter = u;
      u.onend = u.onerror = () => { if (wordUtter === u) wordUtter = null; };
      u.lang = lang;
      const v = pickLocalVoice(synth, voiceName || "", lang);
      if (v) u.voice = v;
      u.rate = 0.9;
      u.volume = Math.max(0, Math.min(1, (settings.ttsVolume == null ? 100 : settings.ttsVolume) / 100));
      synth.speak(u);
    } catch (_e) { /* no voice for this language: stay silent */ }
  }
  function speakWord(word, lang) {
    stopWordAudio();
    // A cloud line on air has the speaker, same rule as the browser voices.
    if (settings.ttsEnabled && ttsAudio && !ttsAudio.paused && !ttsAudio.ended) return;
    const seq = wordSpeakSeq;
    // "voice": the Spoken Captions voice; "own": the word voice chosen on the
    // Word Hovering page. The worker knows which; both arrive as a word.
    if (settings.hoverSpeak !== "voice" && settings.hoverSpeak !== "own") {
      speakWordBrowser(word, lang); return;
    }
    const sent = extCall(() => chrome.runtime.sendMessage(
      { type: "ttsSpeak", text: word, targetLang: lang, urgent: true, word: {} }, (resp) => {
        if (seq !== wordSpeakSeq || orphaned) { void chrome.runtime.lastError; return; }
        if (chrome.runtime.lastError || !resp || !resp.ok) { speakWordBrowser(word, lang); return; }
        if (resp.local || !resp.b64) { speakWordBrowser(word, lang, resp.voice); return; }
        try {
          const d = ttsDecode(resp.b64, resp.mime);
          stopWordAudio();
          wordAudio = d.audio; wordAudioUrl = d.url;
          d.audio.volume = Math.max(0, Math.min(1, (settings.ttsVolume == null ? 100 : settings.ttsVolume) / 100));
          d.audio.play().catch(() => {});
        } catch (_e) { speakWordBrowser(word, lang); }
      }));
    if (!sent) speakWordBrowser(word, lang);
  }
  function armWordSpeak(w) {
    clearTimeout(wordSpeakTimer);
    if (!settings.hoverSpeak || settings.hoverSpeak === "off") return;
    wordSpeakTimer = setTimeout(() => {
      if (wordCardFor !== w || !w.isConnected) return;
      speakWord(w.dataset.w, wordLangOf(w));
    }, WORD_SPEAK_DWELL_MS);
  }
  function showWordCard(w) {
    if (!overlay || !w.isConnected || !globalThis.DS_PINYIN) return;
    const word = w.dataset.w;
    cardPause();
    armWordSpeak(w);
    if (w.dataset.l) {
      wordCardFor = w;
      if (!wordCardEl) wordCardEl = makeWordCard();
      showWordCardGeneric(w);
      return;
    }
    if (wordCardEl) wordCardEl.removeAttribute("dir");
    wordCardFor = w;
    const seq = ++wordCardSeq;
    const live = () => seq === wordCardSeq && !!wordCardFor;
    if (!wordCardEl) wordCardEl = makeWordCard();
    wordCardEl.textContent = "";
    const top = wcEl("div", "ytds-wc-top");
    const hz = wcEl("span", "ytds-wc-hz", word);
    hz.lang = "zh";
    const py = wcEl("span", "ytds-wc-py",
      w.dataset.py || (DS_PINYIN.wordPinyin && DS_PINYIN.wordPinyin(word)) || "");
    top.append(hz, py);
    const tr = wcEl("div", "ytds-wc-tr", "…");
    const dict = wcEl("div", "ytds-wc-dict");
    wordCardEl.append(top, tr, dict, wcActions(w));
    overlay.appendChild(wordCardEl);
    placeWordCard(w);
    wordTranslate(word, (text) => {
      if (!live()) return;
      tr.textContent = text && text !== word ? text : "";
      placeWordCard(wordCardFor);
    });
    wordDict(word, (d) => {
      if (!live()) return;
      if (d && d.hsk) top.appendChild(wcEl("span", "ytds-wc-hsk", "HSK " + (d.hsk >= 7 ? "7-9" : d.hsk)));
      wcRenderDict(dict, d, word, py.textContent);
      placeWordCard(wordCardFor);
      // With the AI model on, an example sentence joins the dictionary.
      if (settings.wordAi) wordInfoFor(word, wordLangOf(w), (info) => {
        if (!live() || !info || !info.example) return;
        dict.appendChild(wcEl("div", "ytds-wc-ety", info.example));
        placeWordCard(wordCardFor);
      });
    });
  }
  function onLineMouseDown(e) {
    // With select-and-copy on, a drag selects text: no phrase card on top.
    phraseFrom = (!settings.selectText && e.button === 0) ? wordAt(e) : null;
    phraseMarked = false;
    // A drag across words is a phrase lookup, not a text selection (unless
    // select-and-copy is on, where selecting is the point).
    if (phraseFrom && !settings.selectText) e.preventDefault();
    if (wordAt(e)) {
      e.stopPropagation();
      // With select-and-copy on, a press on a word can start a selection
      // too: it is a selection gesture, and the word card stays out of it.
      if (!settings.selectText || e.button !== 0) return;
      hideWordCard();
    }
    if (!settings.selectText || e.button !== 0) return;
    selectGesture = true;
    strayClickArmed = false;
    e.stopPropagation();
  }
  function onLineContextMenu(e) {
    if (!settings.selectText) return;
    e.stopPropagation();
  }
  function onAnyMouseUp(e) {
    if (!selectGesture) return;
    selectGesture = false;
    strayClickArmed = !(overlay && overlay.contains(e.target));
  }
  function onStrayClick(e) {
    if (!strayClickArmed) return;
    strayClickArmed = false;
    e.stopPropagation();
    e.preventDefault();
  }
  window.addEventListener("mouseup", onAnyMouseUp, true);
  window.addEventListener("click", onStrayClick, true);

  // ---- phrase lookup ----------------------------------------------------------
  // Press on one word and release on another of the same line: the card opens
  // for everything in between (an idiom, a set phrase, a verb with its
  // particle). The words light up while dragging. The card stays put until a
  // press elsewhere or Escape, since the pointer is already on another word.
  const PHRASE_MAX_WORDS = 12;
  function phraseWords(a, b) {
    const line = a && a.closest(".ytds-line");
    if (!line || !b || b.closest(".ytds-line") !== line) return null;
    const ws = Array.from(line.querySelectorAll(".ytds-w"));
    let i = ws.indexOf(a), j = ws.indexOf(b);
    if (i < 0 || j < 0 || i === j) return null;
    if (i > j) { const x = i; i = j; j = x; }
    return ws.slice(i, Math.min(j, i + PHRASE_MAX_WORDS - 1) + 1);
  }
  function phraseClearMarks() {
    if (!phraseMarked || !overlay) return;
    phraseMarked = false;
    for (const n of overlay.querySelectorAll(".ytds-w-phrase")) n.classList.remove("ytds-w-phrase");
  }
  function phraseOver(e) {
    const w = wordAt(e);
    if (!w || !phraseFrom) return;
    const ws = phraseWords(phraseFrom, w);
    phraseClearMarks();
    if (!ws) return;
    clearTimeout(wordCardTimer);
    if (wordCardEl && wordCardEl.isConnected) hideWordCard();
    for (const n of ws) n.classList.add("ytds-w-phrase");
    phraseMarked = true;
  }
  function phraseText(ws) {
    const r = document.createRange();
    r.setStartBefore(ws[0]);
    r.setEndAfter(ws[ws.length - 1]);
    const frag = r.cloneContents();
    for (const n of frag.querySelectorAll("rt, rp")) n.remove();
    return String(frag.textContent || "").replace(/\s+/g, " ").trim();
  }
  // What the card code needs of a word element, for a run of words.
  // Not a DOM node: code that needs one takes .node (the first word).
  function phraseAnchor(words) {
    const ds = { w: phraseText(words), py: words.map((x) => x.dataset.py || "").filter(Boolean).join(" ") };
    if (words[0].dataset.l) ds.l = words[0].dataset.l;
    return {
      dataset: ds, phrase: true, ws: words,
      get node() { return this.ws[0]; },
      get isConnected() { return this.ws[0].isConnected && this.ws[this.ws.length - 1].isConnected; },
      getBoundingClientRect() {
        const a = this.ws[0].getBoundingClientRect(), b = this.ws[this.ws.length - 1].getBoundingClientRect();
        const left = Math.min(a.left, b.left), right = Math.max(a.right, b.right);
        const top = Math.min(a.top, b.top), bottom = Math.max(a.bottom, b.bottom);
        return { left, right, top, bottom, width: right - left, height: bottom - top };
      },
      contains(n) { return this.ws.some((x) => x.contains(n)); }
    };
  }
  function onPhraseUp(e) {
    const a = phraseFrom;
    phraseFrom = null;
    phraseClearMarks();
    if (!a || e.button !== 0) return;
    const ws = phraseWords(a, wordAt(e));
    if (!ws) return;
    const anchor = phraseAnchor(ws);
    if (!anchor.dataset.w) return;
    // The click that follows lands on the line (the two words' common
    // ancestor), which is the player's play/pause: it is ours.
    strayClickArmed = true;
    clearTimeout(wordCardTimer);
    clearTimeout(wordCardHideTimer);
    showWordCard(anchor);
    phrasePinned = true;
  }
  function onPhraseDismiss(e) {
    if (!phrasePinned) return;
    if (wordCardEl && wordCardEl.contains(e.target)) return;
    hideWordCard();
  }
  window.addEventListener("mouseup", onPhraseUp, true);
  document.addEventListener("mousedown", onPhraseDismiss, true);

  function applySelectText() {
    if (!overlay) return;
    overlay.classList.toggle("ytds-select", !!settings.selectText);
    if (!settings.selectText) { selectGesture = false; flushHeldLines(); }
  }

  // ---- video summary --------------------------------------------------------
  // BYO-only, click-to-request, chunked map→reduce. The panel is a content
  // surface like the overlay and the menu: textContent rendering only, closed
  // on navigation / orphaning / the master switch, absolute inside the player
  // so fullscreen keeps it.
  const SUM_CHUNK_CHARS = 9000;
  const SUM_OVERLAP_CHARS = 900;
  function sumStamp(sec) {
    const t = Math.max(0, Math.round(sec));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), r = t % 60;
    const rr = String(r).padStart(2, "0");
    return h ? h + ":" + String(m).padStart(2, "0") + ":" + rr : m + ":" + rr;
  }
  function sumParseStamp(str) {
    const m = String(str || "").trim().match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
    if (!m) return -1;
    return m[3] != null
      ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3])
      : (+m[1]) * 60 + (+m[2]);
  }
  // The ORIGINAL track feeds the model (translate+summarize in one pass: the
  // reply is asked for in targetLang); stamps ride in the text so chapters
  // can only anchor to marks that exist.
  function sumRows() {
    const rows = [];
    if (!cueList) return rows;
    for (const c of cueList) {
      const x = String(c.text || "").trim();
      if (x) rows.push("[" + sumStamp((c.start || 0) / 1000) + "] " + x);
    }
    return rows;
  }
  function sumChunksFromRows(lines) {
    const chunks = [];
    let cur = [], size = 0;
    for (const l of lines) {
      if (size + l.length > SUM_CHUNK_CHARS && cur.length) {
        chunks.push(cur.join("\n"));
        // ~10% tail rides into the next chunk so a point cut at the seam is
        // whole in at least one of them.
        const keep = []; let kept = 0;
        for (let i = cur.length - 1; i >= 0 && kept < SUM_OVERLAP_CHARS; i--) {
          keep.unshift(cur[i]); kept += cur[i].length;
        }
        cur = keep; size = kept;
      }
      cur.push(l); size += l.length;
    }
    if (cur.length) chunks.push(cur.join("\n"));
    return chunks;
  }

  let sumEl = null;
  let sumEpoch = 0;               // bumped on close: in-flight replies are stale
  // The last finished summary, and what it was a summary OF. Closing the panel
  // and opening it again used to re-run the whole thing: a second full charge
  // against the reader's own quota for a result they had just read. The key is
  // the track, the provider and the target language: change any of the three
  // and it is a different summary, so the price is quoted again.
  let sumCache = null;
  function sumForget() { sumCache = null; }
  function sumClose() {
    txClose();                       // the transcript shares the corner and the lifecycle
    sumEpoch++;
    if (sumEl) { try { sumEl.remove(); } catch (_e) { /* ignore */ } sumEl = null; }
  }
  function sumNode(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function sumBody() {
    const player = getPlayer();
    if (!player) return null;
    if (!sumEl || !sumEl.isConnected) {
      txClose();
      sumEl = sumNode("div", "ytds-sum");
      sumEl.addEventListener("mousedown", (e) => e.stopPropagation());
      swallowClicks(sumEl);
      // The panel opens INSIDE the player, so focus stayed on the player and
      // its buttons were a long tab away. It takes focus itself: the panel,
      // not a button in it: the export dialog can put focus on its confirm key
      // because it owns the page, but here the space bar belongs to YouTube,
      // and a focused "Summarize" would turn Pause into Spend.
      sumEl.tabIndex = -1;
      sumEl.setAttribute("role", "region");
      sumEl.setAttribute("aria-label", ct("sumPanelTitle", "视频总结"));
      const head = sumNode("div", "ytds-sum-head");
      head.appendChild(sumNode("span", "ytds-sum-title", ct("sumPanelTitle", "视频总结")));
      const close = sumNode("button", "ytds-sum-close", "\u00d7");
      close.type = "button";
      close.setAttribute("aria-label", ct("sumClose", "关闭"));
      close.addEventListener("click", sumClose);
      head.appendChild(close);
      sumEl.appendChild(head);
      sumEl.appendChild(sumNode("div", "ytds-sum-body"));
      player.appendChild(sumEl);
      try { sumEl.focus({ preventScroll: true }); } catch (_e) { /* ignore */ }
    }
    const body = sumEl.querySelector(".ytds-sum-body");
    body.textContent = "";
    return body;
  }
  function sumButton(label, cls, onClick) {
    const b = sumNode("button", "ytds-sum-btn" + (cls ? " " + cls : ""), label);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }
  function sumSeek(sec) {
    if (sec < 0) return;
    SITE.seek(sec);                  // Netflix must seek through its player API
  }
  // TLDR: line, "@ stamp title" chapters, "- point" bullets, the contract
  // sumOnceMessages/sumReduceMessages pin on the worker side. Parsed
  // tolerantly: a line that fits nothing joins the open chapter as a point.
  function sumRender(text, failedParts) {
    const body = sumBody();
    if (!body) return;
    let chapters = null;
    for (const raw of String(text || "").split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      const tl = line.match(/^TLDR[::]\s*(.*)$/i);
      if (tl) { body.appendChild(sumNode("p", "ytds-sum-tldr", tl[1])); continue; }
      // The stamps ride the input as [m:ss], and a model that copies them
      // verbatim writes "@ [0:44] title", measured on qwen2.5:7b live. The
      // brackets are welcome either way; only the stamp inside them matters.
      const ch = line.match(/^@\s*\[?(\d+:\d{2}(?::\d{2})?)\]?\s*(.*)$/);
      if (ch) {
        chapters = chapters || body.appendChild(sumNode("div", "ytds-sum-chapters"));
        // One grid per chapter: the stamp sits in the first column and both
        // the title and every point that follows sit in the second. The
        // points used to be siblings of the stamp indented by a fixed 46px,
        // which is the width of "0:05" and nothing else, an hour-long video
        // stamps 1:02:33 and the text under it stopped lining up with the
        // heading it belonged to.
        const sec = sumNode("section", "ytds-sum-sec");
        const stamp = sumParseStamp(ch[1]);
        sec.appendChild(sumButton(ch[1], "ytds-sum-stamp", () => sumSeek(stamp)));
        sec.appendChild(sumNode("h3", "ytds-sum-ch-title", ch[2]));
        chapters.appendChild(sec);
        continue;
      }
      const pt = line.match(/^[-•]\s*(.*)$/);
      const dest = chapters && chapters.lastChild ? chapters.lastChild : null;
      const li = sumNode("div", "ytds-sum-pt", pt ? pt[1] : line);
      if (dest) dest.appendChild(li); else body.appendChild(li);
    }
    if (failedParts > 0) {
      body.appendChild(sumNode("p", "ytds-sum-warn",
        tsub("sumFailedPart", [String(failedParts)], "有 $1$ 段没能总结，以上是其余部分。")));
    }
  }
  // The refusals worth naming here. Each already has a sentence in every
  // language on the translate side, each is self-contained (none names a field
  // or a button this panel does not have), and each is something the reader
  // can act on. "Try again later" stays for the one code it is actually true
  // of (rate limiting) and for anything unrecognised: said over a rejected
  // key or an empty account it sent the reader back to press the same button
  // on the same broken setup.
  function sumErrLine(code) {
    if (code === "auth") {
      return ct("byoErrAuth", "Key 被拒绝（401）：检查是不是完整复制、是不是还有效。");
    }
    if (code === "quota") {
      return ct("byoErrQuota", "这个账号本期的余额或额度已经用完，去服务商后台充值或等下个周期。");
    }
    if (code === "forbidden") {
      return ct("byoErrForbidden", "服务商拒绝了这次调用（403）。通常不是 Key 写错了，而是这个账号不被允许这样调用，余额不足、实名认证还没做、这个模型没开通，或者所在地区受限。去服务商后台看看账号状态。");
    }
    if (code === "netfail") {
      return ct("byoErrNetfail", "连不上这个接口(网络或区域限制)。");
    }
    return "";
  }
  function sumFail(resp) {
    const code = (resp && resp.code) || "failed";
    if (code === "noProvider" || code === "needLlm" || code === "noKey" ||
        code === "noModel" || code === "badBaseUrl") { sumNeedKeyState(); return; }
    const body = sumBody();
    if (!body) return;
    const named = sumErrLine(code);
    body.appendChild(sumNode("p", "ytds-sum-warn",
      named || ct("sumFail", "总结失败，稍后再试。")));
  }
  function sumNeedKeyState() {
    const body = sumBody();
    if (!body) return;
    body.appendChild(sumNode("p", null,
      ct("sumNeedKey", "总结需要你自己的翻译服务（填过 Key 的任何一家，或本机跑的模型）。免费引擎只翻译，不总结。")));
    body.appendChild(sumButton(ct("sumConfigure", "去配置翻译服务"), "ytds-sum-primary",
      () => extCall(() => chrome.runtime.sendMessage({ type: "openOptions" }))));
  }
  function sumProgress(done, total, myEpoch) {
    const body = sumBody();
    if (!body) return;
    body.appendChild(sumNode("p", "ytds-sum-busy",
      tsub("sumWorking", [String(done), String(total)], "总结中… 第 $1$/$2$ 段")));
    body.appendChild(sumButton(ct("exportConfirmBack", "取消"), null,
      () => { if (myEpoch === sumEpoch) sumClose(); }));
  }
  function sumKeep(name, text, failed) {
    sumCache = { track: cueTrackId, name: name, lang: settings.targetLang,
      text: text, failed: failed };
  }
  function sumRun(chunks, name) {
    const myEpoch = sumEpoch;
    const total = chunks.length;
    if (total === 1) {
      sumProgress(0, 1, myEpoch);
      extCall(() => chrome.runtime.sendMessage(
        { type: "sumOnce", text: chunks[0], targetLang: settings.targetLang }, (resp) => {
          if (myEpoch !== sumEpoch) return;
          if (chrome.runtime.lastError || !resp || !resp.ok) { sumFail(resp); return; }
          sumKeep(name, resp.summary, 0);
          sumRender(resp.summary, 0);
        }));
      return;
    }
    const notes = [];
    let failed = 0, lastFail = null;
    const step = (i) => {
      // Redundant with the reply-side epoch check below and kept on purpose
      // (the D83/D85 double-guard shape): each survives alone, the pair died
      // together under combined mutation. This half is what stops a DIRECT
      // step() call after a close, if a refactor ever adds one.
      if (myEpoch !== sumEpoch) return;             // closed / cancelled
      if (i >= total) {
        const good = notes.filter((x) => x != null);
        if (!good.length) { sumFail(lastFail); return; }
        extCall(() => chrome.runtime.sendMessage(
          { type: "sumReduce", notes: good, targetLang: settings.targetLang }, (resp) => {
            if (myEpoch !== sumEpoch) return;
            if (chrome.runtime.lastError || !resp || !resp.ok) { sumFail(resp); return; }
            sumKeep(name, resp.summary, failed);
            sumRender(resp.summary, failed);
          }));
        return;
      }
      sumProgress(i, total, myEpoch);
      extCall(() => chrome.runtime.sendMessage(
        { type: "sumMap", text: chunks[i], targetLang: settings.targetLang }, (resp) => {
          if (myEpoch !== sumEpoch) return;
          if (chrome.runtime.lastError || !resp || !resp.ok) {
            // A refused key or an empty wallet is the same for every part that
            // is left: say so now instead of asking for each of them.
            if (resp && EXPORT_FATAL.has(resp.code)) { sumFail(resp); return; }
            failed++; notes[i] = null;
            lastFail = resp || lastFail;
          } else notes[i] = resp.notes;
          step(i + 1);
        }));
    };
    step(0);
  }
  function openSummary() {
    const rows = sumRows();
    if (!rows.length) {
      const body = sumBody();
      // Two different empties. With the overlay switched off there are no rows
      // because we tore them down, not because the video has none: saying
      // "this video has no caption track" over a video whose captions the
      // reader can see burned into the picture is the product being wrong
      // about something the reader can check.
      if (body) {
        body.appendChild(sumNode("p", null, settings.enabled
          ? ct("sumEmpty", "这支视频没有可用的字幕轨。")
          : ct("sumNeedSubs", "先把字幕打开再总结，总结是照着字幕轨做的。")));
      }
      return;
    }
    const chunks = sumChunksFromRows(rows);
    const myEpoch = sumEpoch;
    const body = sumBody();
    if (!body) return;
    body.appendChild(sumNode("p", "ytds-sum-busy", "…"));
    extCall(() => chrome.runtime.sendMessage({ type: "sumInfo" }, (info) => {
      if (myEpoch !== sumEpoch) return;
      if (chrome.runtime.lastError || !info || !info.ok) { sumFail(null); return; }
      if (!info.configured || info.kind !== "llm") { sumNeedKeyState(); return; }
      // Already summarized, and nothing about it has changed: give the reader
      // back what they paid for instead of charging them for it twice. The
      // way to spend again is a button that says so and goes through the
      // same quote as the first time.
      const keep = sumCache;
      if (keep && keep.track === cueTrackId && keep.name === info.name &&
          keep.lang === settings.targetLang) {
        sumRender(keep.text, keep.failed);
        const b1 = sumEl && sumEl.querySelector(".ytds-sum-body");
        if (b1) {
          b1.appendChild(sumButton(ct("sumAgain", "重新总结"), "ytds-sum-again", () => {
            if (myEpoch !== sumEpoch) return;
            sumForget();
            openSummary();
          }));
        }
        return;
      }
      // The whole track leaves the browser and burns the user's own quota:
      // said out loud BEFORE the first request, the export precedent.
      const b2 = sumBody();
      if (!b2) return;
      // Display through the provider's shortKey (the raw short put 「百炼」
      // into nineteen locales here); identity checks above stay on the raw
      // name: a cache must not change identity with the UI language.
      const provName = (info.nameKey && ct(info.nameKey, info.name)) || info.name;
      b2.appendChild(sumNode("p", null,
        tsub("sumConfirm", [provName, String(chunks.length)],
          "会把整条字幕发给 $1$，分 $2$ 段，花的是你自己的额度。")));
      b2.appendChild(sumButton(ct("sumStart", "开始总结"), "ytds-sum-primary",
        () => { if (myEpoch === sumEpoch) sumRun(chunks, info.name); }));
      b2.appendChild(sumButton(ct("exportConfirmBack", "取消"), null,
        () => { if (myEpoch === sumEpoch) sumClose(); }));
    }));
  }

  // ---- the in-player menu (behind the toggle button's arrow) ---------------
  // Entry plan B, picked 2026-08-24: the button keeps its one job, a click
  // still toggles the subtitles, and a small arrow in its corner pulls out a
  // menu with the high-frequency switches, so turning read-aloud or
  // select-and-copy on or off no longer needs the popup. Every row writes the
  // SAME sync key the popup writes and lets storage.onChanged do the real
  // work, so the two UIs cannot drift apart.
  let menuEl = null;
  let moreEl = null;

  function ct(key, fb) {
    if (uiTable && uiTable[key] && uiTable[key].message) return uiSubst(uiTable[key]);
    try { return chrome.i18n.getMessage(key) || fb; } catch (_e) { return fb; }
  }
  // ct with $1$-style substitutions; the fallback substitutes too, or the rig
  // (whose getMessage answers nothing) would show literal "$1$" to a reader.
  function tsub(key, subs, fb) {
    try {
      if (uiTable && uiTable[key] && uiTable[key].message) return uiSubst(uiTable[key], subs);
      const v = chrome.i18n.getMessage(key, subs);
      if (v) return v;
    } catch (_e) { /* fall through to the inline fallback */ }
    let out = String(fb || "");
    (subs || []).forEach((x, i) => { out = out.split("$" + (i + 1) + "$").join(String(x)); });
    return out;
  }

  // One stroke family for the menu (1.8px, round caps, currentColor): the
  // in-player equivalent of provider-icons' single visual system. Static
  // markup only; the label is set with textContent, never markup. The
  // selection glyph is two subtitle lines with the top one boxed: an I-beam
  // reads as "edit", and this toggle edits nothing.
  const MENU_SVG_ATTRS = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
  const MENU_ICONS = {
    enabled: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M6.5 12.2h6.5M6.5 15.4h9.5"/></svg>',
    ttsEnabled: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><path d="M4.5 10v4h3l4.5 3.8V6.2L7.5 10h-3z"/><path d="M15.2 9.6a3.6 3.6 0 0 1 0 4.8M17.6 7.6a6.6 6.6 0 0 1 0 8.8"/></svg>',
    hoverSpeak: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><path d="M4 17l3.6-10h.8L12 17M5.4 13.4h5.2"/><path d="M15 9.8a3 3 0 0 1 0 4.4M17.6 7.6a6.2 6.2 0 0 1 0 8.8"/></svg>',
    selectText: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><rect x="3.2" y="6.6" width="13.6" height="4.8" rx="1.4"/><path d="M6 9h8M6 16.4h12"/></svg>',
    summary: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><rect x="5" y="4" width="14" height="16" rx="2"/><path d="M8.5 9h7M8.5 12.5h7M8.5 16h4.5"/></svg>',
    size: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><path d="M3.5 18L8.5 6l5 12M5.3 14h6.4"/><path d="M15 18l3-7.2 3 7.2M16 15.6h4"/></svg>',
    pair: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><path d="M4 7h9M8.5 5v2c0 3.5-2 6-4.5 7M6 10c1 2 3 3.6 5.5 4.4"/><path d="M12.5 19l3.5-9 3.5 9M13.7 16.2h4.6"/></svg>',
    shadowPause: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><rect x="5" y="5" width="4" height="14" rx="1.2"/><rect x="11.5" y="5" width="4" height="14" rx="1.2"/><path d="M19 8.5v7"/></svg>',
    transcript: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><path d="M4 6.5h2M8.5 6.5h11.5M4 12h2M8.5 12h11.5M4 17.5h2M8.5 17.5h8"/></svg>',
    subFile: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10A.5.5 0 0 1 7 20z"/><path d="M14 3.5V8h4M9.5 13h6M9.5 16.5h4"/></svg>',
    ocrSites: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M8 14.5h8M9.5 11h5"/></svg>',
    ocrArea: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><rect x="3.5" y="5" width="17" height="14" rx="2"/><rect x="6" y="13" width="12" height="4" rx="1" stroke-dasharray="2 1.6"/></svg>',
    subEarlier: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><path d="M11 7l-5 5 5 5M18 7l-5 5 5 5"/></svg>',
    subLater: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><path d="M6 7l5 5-5 5M13 7l5 5-5 5"/></svg>',
    subRemove: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><path d="M7 7l10 10M17 7L7 17"/></svg>',
    openOptions: '<svg class="ytds-mi-icon" ' + MENU_SVG_ATTRS + '><circle cx="12" cy="12" r="3.1"/><path d="M12 4.6v2.2M12 17.2v2.2M4.6 12h2.2M17.2 12h2.2M6.9 6.9l1.5 1.5M15.6 15.6l1.5 1.5M17.1 6.9l-1.5 1.5M8.4 15.6l-1.5 1.5"/></svg>'
  };
  // The right-hand slot: an empty box that fills with a check, the shape
  // says "this is a switch" even while it is off, which the bare hover-only
  // checkmark never managed. The settings row carries the leave arrow.
  const MENU_STATE_SVG = '<svg class="ytds-mi-state" ' + MENU_SVG_ATTRS + '><rect x="4.2" y="4.2" width="15.6" height="15.6" rx="3.4"/><path class="ytds-check" d="M8 12.3l2.7 2.7 5.4-6"/></svg>';
  const MENU_GO_SVG = '<svg class="ytds-mi-state ytds-mi-go" ' + MENU_SVG_ATTRS + '><path d="M7.5 16.5l9-9M9.5 7.5h7v7"/></svg>';

  // ---- a subtitle file of the reader's own ---------------------------------
  // For a version the site gives no usable subtitles for (an English dub on
  // Crunchyroll, a show without the learning language), or for better ones
  // than the site's. The file stands in for the site's track on this video
  // only: its cues go down the same path as the adapter's, and the adapter's
  // own captures are ignored until the file is removed or the video changes.
  let fileSubs = null;          // { videoId, name, lang, cues, offset }
  let noSubsSeen = false;       // the site said: this version has no subtitles
  let subFileInput = null;
  function fileActive() { return !!fileSubs && fileSubs.videoId === currentVideoId; }
  function pickSubFile() {
    if (orphaned) return;
    if (!subFileInput) {
      subFileInput = document.createElement("input");
      subFileInput.type = "file";
      subFileInput.accept = ".srt,.vtt,.ass,.ssa,.txt";
      subFileInput.style.display = "none";
      subFileInput.addEventListener("click", (e) => e.stopPropagation());
      subFileInput.addEventListener("change", () => {
        const f = subFileInput.files && subFileInput.files[0];
        if (!f) return;
        f.text().then((text) => loadSubText(f.name, text))
          .catch(() => showNotice(ct("subFileFailed", "Could not read subtitles from this file."), false, 6000));
      });
      (document.body || document.documentElement).appendChild(subFileInput);
    }
    subFileInput.value = "";
    try { subFileInput.click(); } catch (_e) { /* ignore */ }
  }
  function guessTextLang(text, cb) {
    const sample = String(text || "").slice(0, 4000);
    // Kana or Hangul settle it before the detector: Japanese is written with
    // kanji too, and a kanji-heavy file used to come back as Chinese.
    const kana = /[\u3040-\u30ff]/.test(sample), hangul = /[\uac00-\ud7af]/.test(sample);
    const fallback = kana ? "ja" : hangul ? "ko" : /[\u3400-\u9fff]/.test(sample) ? "zh-Hans" : "en";
    try {
      chrome.i18n.detectLanguage(sample, (r) => {
        void chrome.runtime.lastError;
        const top = r && r.languages && r.languages[0];
        let code = top && top.language && top.language !== "und" ? top.language : "";
        if (kana && (!code || /^zh/i.test(code))) code = "ja";
        else if (/^zh/i.test(code) || (!code && fallback === "zh-Hans")) {
          // Script decides the variant: traditional-only characters are rare
          // in simplified text and common in traditional.
          code = /[們這個說來對時會為與國學後見話]/.test(sample) ? "zh-Hant" : "zh-Hans";
        }
        cb(code || fallback);
      });
    } catch (_e) { cb(fallback); }
  }
  function loadSubText(name, text) {
    const parse = globalThis.DS_SUBPARSE && DS_SUBPARSE.parse;
    const cues = parse ? parse(text, name) : [];
    if (!cues.length) {
      showNotice(ct("subFileFailed", "Could not read subtitles from this file."), false, 6000);
      return;
    }
    guessTextLang(cues.slice(0, 80).map((c) => c.text).join("\n"), (lang) => {
      fileSubs = { videoId: currentVideoId, name: String(name || "subtitles").slice(0, 80), lang, cues, offset: 0 };
      hideNotice();
      if (!settings.enabled) setOnHere(true);
      applyFileSubs();
    });
  }
  function applyFileSubs() {
    if (!fileActive()) return;
    const off = fileSubs.offset;
    const cues = fileSubs.cues.map((c) => ({
      start: Math.max(0, c.start + off), dur: c.dur, text: c.text,
      lastOff: Math.max(0, c.lastOff + off)
    }));
    const forLang = effTransLang(fileSubs.lang);
    const id = "file:" + fileSubs.name + "|" + fileSubs.lang;
    // A uniform shift keeps every gap, so the sentence groups and the cached
    // translations stay valid. Cues pushed before 0 are the exception: they
    // pile up at 0 and regroup, so when that set changes the cache goes too.
    const clamped = fileSubs.cues.reduce((n, c) => n + (c.start + off < 0 ? 1 : 0), 0);
    if (cueTrackId === id && clamped !== (fileSubs.clamped || 0)) {
      transCache.clear(); transInflight.clear(); ttsStop();
    }
    fileSubs.clamped = clamped;
    if (cueTrackId === id) activeCueIdx = -1;    // same track, new timing: redraw
    if (liveNow()) document.documentElement.classList.toggle("ytds-active", !!settings.enabled);
    onCues({
      cues, tcues: null, aligned: null, trackKind: "manual",
      // isSameLang, not "same base language": Simplified to Traditional is a
      // real conversion, as it is for the sites' own tracks.
      sameLang: !settings.learnLang && globalThis.__dsSubText.isSameLang(fileSubs.lang, forLang),
      forLang, tlangStatus: 0, trackId: id,
      nonce: configNonce, videoId: currentVideoId
    });
  }
  function shiftFileSubs(ms) {
    if (!fileActive()) return;
    fileSubs.offset = Math.max(-600000, Math.min(600000, fileSubs.offset + ms));
    applyFileSubs();
  }
  function removeFileSubs() {
    if (!fileSubs) return;
    fileSubs = null;
    cueTrackId = "";
    cueList = null;
    activeCueIdx = -1;
    forceBlankLines();
    if (liveNow()) applyStateToDom(false);
    else if (settings.enabled) sendConfig();     // the site's own track again
  }

  // ---- a notice on the player ------------------------------------------------
  // One short line over the picture, for what the reader should know and can
  // act on: no subtitles in this version, a file that could not be read, or
  // the popup asking for a file (the file picker needs a press in the page).
  let noticeEl = null, noticeTimer = 0;
  function showNotice(text, withPick, ttlMs) {
    const player = getPlayer();
    if (!player || orphaned) return;
    hideNotice();
    noticeEl = document.createElement("div");
    noticeEl.className = "ytds-notice";
    for (const ev of ["mousedown", "pointerdown", "click", "dblclick"]) {
      noticeEl.addEventListener(ev, (e) => e.stopPropagation());
    }
    const span = document.createElement("span");
    span.textContent = text;
    noticeEl.appendChild(span);
    // withPick: true for the file picker, or {label, run} for another
    // one-press fix offered with the notice.
    if (withPick) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ytds-notice-btn";
      const act = typeof withPick === "object" ? withPick : null;
      b.textContent = act ? act.label : ct("menuSubFile", "Load subtitle file (SRT/VTT)");
      b.addEventListener("click", (e) => {
        e.preventDefault();
        if (act) { hideNotice(); act.run(); } else pickSubFile();
      });
      noticeEl.appendChild(b);
    }
    const x = document.createElement("button");
    x.type = "button";
    x.className = "ytds-notice-x";
    x.textContent = "×";
    x.setAttribute("aria-label", ct("sumClose", "Close"));
    x.addEventListener("click", (e) => { e.preventDefault(); hideNotice(); });
    noticeEl.appendChild(x);
    player.appendChild(noticeEl);
    if (ttlMs) noticeTimer = setTimeout(hideNotice, ttlMs);
  }
  function hideNotice() {
    clearTimeout(noticeTimer);
    if (noticeEl) { try { noticeEl.remove(); } catch (_e) { /* ignore */ } noticeEl = null; }
  }

  // Subtitles in a third language (Spanish subtitles on a Chinese show, while
  // learning Chinese and reading Greek): every line is translated twice, once
  // into each language. Said once per tab for each combination, with the
  // one-press way back to a single translation.
  const thirdNoticeSeen = new Set();
  function maybeThirdLangNotice() {
    if (!thirdLangMode() || fileActive()) {
      // The reader took the tip and picked other subtitles: it has done its job.
      if (noticeEl && noticeEl.dataset.third) hideNotice();
      return;
    }
    const subs = trackLang();
    const combo = [subs, settings.learnLang, settings.targetLang].join("|");
    if (thirdNoticeSeen.has(combo)) return;
    thirdNoticeSeen.add(combo);
    const names = [langName(subs), langName(settings.learnLang), langName(settings.targetLang)];
    const paid = settings.engine === "byo";
    const text = paid
      ? tsub("thirdLangNoticePaid", names,
        "The subtitles are in neither language of your pair ($2$, $3$), so each line is translated twice. Choose subtitles in one of the two if there are any. Your AI provider may charge you double.")
      : tsub("thirdLangNoticeFree", names,
        "The subtitles are in neither language of your pair ($2$, $3$), so each line is translated twice. Choose subtitles in one of the two if there are any.");
    showNotice(text, subs === "und" ? null : {
      label: tsub("thirdLangKeepOriginal", [names[0]], "Show $1$ instead (one translation)"),
      run: () => extCall(() => chrome.storage.sync.set({ thirdLine: "original" }))
    }, 20000);
    if (noticeEl) noticeEl.dataset.third = "1";
  }

  // The learning line still on "…" well after its sentence began, more than
  // once: say why, instead of leaving the reader to guess. Once per video.
  const SLOW_LINE_MS = 3500;
  let slowHits = 0, slowNoticeVid = "";
  function watchSlowLine(isDone, vid, epoch) {
    setTimeout(() => {
      if (epoch !== cueEpoch || vid !== cueVideoId) return;
      if (isDone()) { slowHits = Math.max(0, slowHits - 1); return; }
      if (++slowHits < 3 || slowNoticeVid === cueVideoId) return;
      slowNoticeVid = cueVideoId;
      showNotice(thirdLangMode()
        ? ct("slowNoticeThird", "Translations are arriving slowly: each line is being translated into two languages. They will catch up. To halve the wait, show the original subtitles on the lower line (Options, Translation languages).")
        : ct("slowNotice", "Translations are arriving slowly. They will catch up. If this keeps happening, your translation service may be busy or limiting requests (Options, Translation service)."),
        false, 12000);
    }, SLOW_LINE_MS);
  }

  // ---- where the lines come from (menu header) --------------------------------
  const SITE_NAME = SITE.name || SITE.id;
  function uiLangTag() {
    const u = settings.uiLocale && settings.uiLocale !== "auto" ? settings.uiLocale : "";
    try { return (u || chrome.i18n.getUILanguage() || "en").replace(/_/g, "-"); } catch (_e) { return "en"; }
  }
  function langName(code) {
    if (!code || code === "und") return "?";
    let n = code;
    // The language, not the region: "Chinese", not "Chinese (China)".
    const base = String(code).split(/[-_]/)[0];
    try { n = new Intl.DisplayNames([uiLangTag()], { type: "language" }).of(base) || code; } catch (_e) { /* keep code */ }
    return n.charAt(0).toLocaleUpperCase(uiLangTag()) + n.slice(1);
  }
  function sourceInfo() {
    let src = "";
    if (fileActive()) {
      let secs = (fileSubs.offset / 1000).toFixed(1);
      try { secs = (fileSubs.offset / 1000).toLocaleString(uiLangTag(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }); } catch (_e) { /* keep */ }
      const off = fileSubs.offset ? " (" + (fileSubs.offset > 0 ? "+" : "") + secs + " s)" : "";
      src = tsub("menuSrcFile", [fileSubs.name + off], "Source: file $1$");
    } else if (ocrSupplying()) {
      src = ct("menuSrcOcr", "Source: subtitles read from the picture");
    } else if (cueList && cueList.length && cueTrackId) {
      src = tsub("menuSrcPlatform", [SITE_NAME, langName(trackLang())],
        "Source: $1$ subtitles ($2$)");
    } else if (pollTimer && (seenLang || lastSource)) {
      // Read off the site's own caption layer, line by line: subtitles too.
      src = tsub("menuSrcPlatform", [SITE_NAME, langName(trackLang())],
        "Source: $1$ subtitles ($2$)");
    } else if (liveNow()) {
      return { src: ct("menuSrcLive", "Live video: not supported"), lines: "" };
    } else if (nocuesFallback || noSubsSeen) {
      return { src: ct("menuSrcNone", "Source: no subtitles found"), lines: "" };
    } else {
      return null;
    }
    const tl = trackLang();
    let langs;
    if (cueSameLang) langs = [tl];
    else if (thirdLangMode()) langs = [settings.learnLang, settings.targetLang];
    else if (learnIsTrans()) langs = [transLang(), tl];
    else langs = [tl, transLang()];
    const lines = tsub("menuSrcLines", [langs.filter(Boolean).map(langName).join(" + ")], "Showing: $1$");
    return { src, lines };
  }
  function paintSourceInfo() {
    if (!menuEl) return;
    let box = menuEl.querySelector(".ytds-msrc");
    const info = sourceInfo();
    if (!info) { if (box) box.remove(); return; }
    if (!box) {
      box = document.createElement("div");
      box.className = "ytds-msrc";
      menuEl.insertBefore(box, menuEl.firstChild);
    }
    box.textContent = "";
    const a = document.createElement("div");
    a.textContent = info.src;
    box.appendChild(a);
    if (info.lines) {
      const b = document.createElement("div");
      b.className = "ytds-msrc-lines";
      b.textContent = info.lines;
      box.appendChild(b);
    }
  }

  const MENU_ROWS = [
    { key: "enabled", label: () => ct("menuSubtitles", "字幕") },
    { key: "ttsEnabled", label: () => ct("optNavReadaloud", "朗读") },
    // Its own SHORT key, not the popup checkbox's sentence: a menu row is a
    // name, and the sentence wrapped to two lines and read as an action.
    { key: "selectText", label: () => ct("menuSelectText", "选中复制") },
    // Not a boolean: off / the browser's voices / the Spoken Captions voice.
    // The row switches it off and back on to the voice it had.
    { key: "hoverSpeak", label: () => ct("menuHoverSpeak", "Say words on hover"),
      get: () => !!settings.hoverSpeak && settings.hoverSpeak !== "off",
      set: (on) => {
        if (!on && settings.hoverSpeak !== "off") hoverSpeakLast = settings.hoverSpeak;
        return on ? (hoverSpeakLast || settings.hoverSpeakMode || "browser") : "off";
      } },
    { key: "shadowPause", label: () => ct("menuShadow", "Pause after each line") },
    // Subtitles in neither of the reader's languages (only English, learning
    // Chinese, reading Greek): the lower line in the reader's own language,
    // translated too, or the subtitle text as it is. Only shown then.
    { key: "thirdLine", icon: "pair", label: () => tsub("menuThirdLine", [langName(settings.targetLang)], "Translate into my language ($1$)"),
      show: () => thirdLangCase(),
      get: () => settings.thirdLine !== "original",
      set: (on) => (on ? "native" : "original") },
    { key: "size", label: () => ct("menuSize", "Subtitle size"), step: (dir) => stepSizes(dir),
      value: () => String(settings.origSize), names: () => [
        ct("menuSizeDown", "Smaller subtitles"), ct("menuSizeUp", "Larger subtitles")] },
    // Per site: the stored value is the whole map, this row flips its entry.
    { key: "ocrSites", label: () => ct("menuOcr", "Read subtitles in the picture"),
      show: () => ocrSiteOk(),
      get: () => ocrOnHere(),
      set: (on) => Object.assign({}, settings.ocrSites || {}, { [SITE.id]: !!on }) },
    { key: "summary", label: () => ct("menuSummary", "总结"), action: true,
      run: () => openSummary() },
    { key: "transcript", label: () => ct("menuTranscript", "Transcript"), action: true,
      run: () => openTranscript() },
    { key: "subFile", label: () => ct("menuSubFile", "Load subtitle file (SRT/VTT)"), action: true,
      run: () => pickSubFile() },
    { key: "ocrArea", label: () => ct("menuOcrArea", "Where the subtitles are in the picture"), action: true,
      show: () => ocrSiteOk() && ocrOnHere(), run: () => openOcrArea() },
    { key: "subEarlier", label: () => ct("menuSubEarlier", "Subtitles earlier (−0.5 s)"), action: true,
      keep: true, show: () => fileActive(), run: () => shiftFileSubs(-500) },
    { key: "subLater", label: () => ct("menuSubLater", "Subtitles later (+0.5 s)"), action: true,
      keep: true, show: () => fileActive(), run: () => shiftFileSubs(500) },
    { key: "subRemove", label: () => ct("menuSubRemove", "Remove subtitle file"), action: true,
      show: () => fileActive(), run: () => removeFileSubs() },
    { key: "openOptions", label: () => ct("openOptions", "设置"), action: true,
      run: () => extCall(() => chrome.runtime.sendMessage({ type: "openOptions" })) }
  ];

  let hoverSpeakLast = "";
  function menuRowOn(row) { return row.get ? row.get() : !!settings[row.key]; }
  function closeMenu() {
    if (menuEl) { try { menuEl.remove(); } catch (_e) { /* ignore */ } menuEl = null; }
    // Paired with the "true" openMenu sets. Left standing, a screen reader goes
    // on announcing a menu that is not on the page, and openMenu calls this
    // first thing, so the flag has to be lowered here rather than only where
    // the reader dismissed it.
    if (toggleBtn) toggleBtn.setAttribute("aria-expanded", "false");
  }

  // The switches, then one row per saved language pair (two or more: with a
  // single pair there is nothing to switch to), then the actions.
  let menuRowsNow = MENU_ROWS;
  function menuRows() {
    const pairs = pairList();
    if (pairs.length < 2) return MENU_ROWS;
    const rows = MENU_ROWS.slice();
    const at = rows.findIndex((r) => r.action);
    const pr = pairs.slice(0, 8).map((p, i) => ({
      key: "pair" + i, icon: "pair", label: () => pairLabel(p),
      get: () => isCurrentPair(p),
      pick: () => applyPair(p)
    }));
    rows.splice(at < 0 ? rows.length : at, 0, ...pr);
    return rows;
  }
  function paintMenuRows() {
    if (!menuEl) return;
    for (const el of menuEl.querySelectorAll(".ytds-mi[data-key]")) {
      const k = el.getAttribute("data-key");
      const def = menuRowsNow.find((r) => r.key === k);
      if (!def || def.action) continue;                    // action rows, not switches
      el.setAttribute("aria-pressed", menuRowOn(def) ? "true" : "false");
    }
  }

  // A row with a value to nudge: the name, then minus, the value and plus. The
  // two buttons carry the menu's class, so the arrow keys reach them too.
  function menuStepRow(row) {
    const box = document.createElement("div");
    box.className = "ytds-mi-steps";
    box.innerHTML = (MENU_ICONS[row.key] || "") + '<span class="ytds-mi-label"></span>';
    box.querySelector(".ytds-mi-label").textContent = row.label();
    const val = document.createElement("span");
    val.className = "ytds-mi-val";
    val.textContent = row.value();
    const names = row.names();
    const mk = (dir, text) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ytds-mi ytds-mi-step";
      b.textContent = text;
      b.title = names[dir < 0 ? 0 : 1];
      b.setAttribute("aria-label", b.title);
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (orphaned) { closeMenu(); return; }
        row.step(dir);
        val.textContent = row.value();
      });
      return b;
    };
    box.append(mk(-1, "\u2212"), val, mk(1, "+"));
    return box;
  }

  function openMenu() {
    if (orphaned) return;
    closeMenu();
    const player = getPlayer();
    if (!player || !toggleBtn || !toggleBtn.isConnected) return;
    // Opened once = the arrow is discovered: retire the first-run pulse for
    // good (one write, ever: the guard keeps every later open silent).
    if (!menuHintKilled) {
      menuHintKilled = true;
      toggleBtn.classList.remove("ytds-menu-hint");
      hideMenuBubble();
      extCall(() => chrome.storage.local.set({ menuHintsLeft: 0 }));
    }
    menuEl = document.createElement("div");
    menuEl.className = "ytds-menu";
    if (toggleBtn) toggleBtn.setAttribute("aria-expanded", "true");
    // Presses inside the menu are the menu's business: they must neither
    // close it (the document listener below) nor pause the player.
    menuEl.addEventListener("mousedown", (e) => e.stopPropagation());
    swallowClicks(menuEl);
    // Arrow keys walk the rows, Home/End jump to the ends, and both wrap. The
    // popup's two menus have done this since they were written; this one was
    // reachable only by Tab, which also walks straight out of the menu and
    // leaves it open behind you. Every key here is swallowed before the player
    // sees it: arrows are seek and volume out there.
    menuEl.addEventListener("keydown", (e) => {
      const keys = ["ArrowDown", "ArrowUp", "Down", "Up", "ArrowLeft", "ArrowRight", "Left", "Right", "Home", "End", "Tab"];
      if (keys.indexOf(e.key) < 0) return;
      const rows = [...menuEl.querySelectorAll(".ytds-mi")];
      if (!rows.length) return;
      const at = rows.indexOf(document.activeElement);
      if (e.key === "Tab") {
        // Leaving by Tab closes it: an open menu the keyboard has walked out of
        // is a panel floating over the video with nothing to dismiss it.
        closeMenu();
        try { if (toggleBtn) toggleBtn.focus(); } catch (_e) { /* ignore */ }
        return;                       // let Tab itself move on from the button
      }
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "ArrowLeft" || e.key === "Left" || e.key === "ArrowRight" || e.key === "Right") {
        const cur = document.activeElement;
        const stepBox = cur && cur.closest && cur.closest(".ytds-mi-steps");
        if (stepBox) {
          const steps = [...stepBox.querySelectorAll(".ytds-mi-step")];
          const si = steps.indexOf(cur);
          if (steps.length > 1 && si >= 0) {
            const go = (e.key === "ArrowLeft" || e.key === "Left") ? Math.max(0, si - 1) : Math.min(steps.length - 1, si + 1);
            try { steps[go].focus(); } catch (_e) { /* ignore */ }
          }
        }
        return;
      }
      const last = rows.length - 1;
      let next = 0;
      if (e.key === "Home") next = 0;
      else if (e.key === "End") next = last;
      else if (e.key === "ArrowUp" || e.key === "Up") next = at <= 0 ? last : at - 1;
      else next = at >= last ? 0 : at + 1;
      try { rows[next].focus(); } catch (_e) { /* ignore */ }
    });
    menuRowsNow = menuRows();
    let pairSep = false;
    for (const row of menuRowsNow) {
      if (row.show && !row.show()) continue;
      // The pairs are a choice of one, set apart from the on/off switches.
      if (row.pick && !pairSep) {
        pairSep = true;
        const sep = document.createElement("div");
        sep.className = "ytds-msep";
        menuEl.appendChild(sep);
      }
      // The switches and the actions live apart: ONE visible seam before the
      // first action row is what tells a row that flips from a row that does.
      if (row.action && !menuEl.querySelector(".ytds-msep-act")) {
        const sep = document.createElement("div");
        sep.className = "ytds-msep ytds-msep-act";
        menuEl.appendChild(sep);
      }
      if (row.step) { menuEl.appendChild(menuStepRow(row)); continue; }
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ytds-mi";
      b.setAttribute("data-key", row.key);
      b.innerHTML = (MENU_ICONS[row.icon || row.key] || "") +
        '<span class="ytds-mi-label"></span>' +
        (row.action ? (row.keep ? "" : MENU_GO_SVG) : MENU_STATE_SVG);
      b.querySelector(".ytds-mi-label").textContent = row.label();
      if (!row.action) b.setAttribute("aria-pressed", menuRowOn(row) ? "true" : "false");
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (orphaned) { closeMenu(); return; }
        if (row.action) {
          // A content script has no openOptionsPage; the worker opens the
          // settings page, and the summary panel opens itself: each action
          // row carries its own run().
          if (row.run) row.run();
          if (row.keep) { paintSourceInfo(); return; }   // timing nudges stay open
          closeMenu();
          return;
        }
        if (row.pick) {
          row.pick();
          paintMenuRows();
          return;
        }
        if (row.set) {
          const val = row.set(!menuRowOn(row));
          settings[row.key] = val;
          paintMenuRows();
          if (row.key === "thirdLine") paintSourceInfo();
          // Reading the picture brings a row of its own (where to read): show
          // it now, not the next time the menu is opened.
          if (row.key === "ocrSites") {
            const typed = document.activeElement === b;
            ocrSync();
            openMenu();
            const again = typed && menuEl && menuEl.querySelector('.ytds-mi[data-key="ocrSites"]');
            if (again) { try { again.focus(); } catch (_e) { /* ignore */ } }
          }
          extCall(() => chrome.storage.sync.set({ [row.key]: val }));
          return;
        }
        if (row.key === "enabled") {           // this site only, like the button
          setOnHere(!settings.enabled);
          paintMenuRows();
          return;
        }
        const next = !settings[row.key];
        settings[row.key] = next;              // optimistic, like onToggleClick
        paintMenuRows();
        if (row.key === "enabled") { updateToggleState(); applyStateToDom(); syncCaptions(); }
        if (row.key === "selectText") applySelectText();
        // Read-aloud is the one key whose storage round-trip is audible: the
        // press said off, a reply already in flight said a whole line, and
        // onChanged only stopped things a beat later. Do locally what the
        // listener would do: stop now, and on the way back on offer the line
        // on screen to the engine instead of waiting for the next boundary.
        if (row.key === "ttsEnabled") {
          // ttsStop here survives mutation for the same reason the reply-path
          // check does (each currently covers for the other) and is kept for
          // the same reason: it is the half that silences audio ALREADY
          // speaking, which no reply-side check can reach.
          if (!next) ttsStop();
          else if (activeCueIdx >= 0 && cueList && cueList[activeCueIdx]) {
            const vv2 = getVideo();
            const cue2 = cueList[activeCueIdx];
            ttsOnCue(activeCueIdx, cue2,
              vv2 ? Math.max(0, vv2.currentTime * 1000 - ttsLineStartMs(activeCueIdx)) : 0);
          }
        }
        extCall(() => chrome.storage.sync.set({ [row.key]: next }));
      });
      menuEl.appendChild(b);
    }
    paintSourceInfo();
    // Right-aligned over the button, above the control bar. The menu is a
    // child of the player, so the offsets are player-relative.
    const pr = player.getBoundingClientRect();
    const br = toggleBtn.getBoundingClientRect();
    menuEl.style.right = Math.max(8, Math.round(pr.right - br.right)) + "px";
    menuEl.style.bottom = Math.max(48, Math.round(pr.bottom - br.top) + 4) + "px";
    player.appendChild(menuEl);
    // Never taller than the player: a mini-player is ~225px high, and richer
    // rows would run the first ones off its top: lower the anchor instead
    // (the redesign review's height audit; measured, not assumed).
    // Small embeds first cap the menu's own height (it scrolls past that),
    // then the anchor comes down if the capped menu still overflows the top.
    menuEl.style.maxHeight = Math.max(96, pr.height - 8) + "px";
    const mh = menuEl.getBoundingClientRect().height;
    const b0 = parseFloat(menuEl.style.bottom) || 0;
    const over = b0 + mh - (pr.height - 4);
    if (over > 0) menuEl.style.bottom = Math.max(4, b0 - over) + "px";
    // The floating button (Netflix, Crunchyroll) sits on the player's right
    // edge, halfway down: open the menu beside it, to its left, centred on the
    // button and kept inside the player.
    if (br.height && toggleBtn.closest(".ytds-floatbar")) {
      menuEl.style.bottom = "auto";
      menuEl.style.right = Math.max(4, Math.round(pr.right - br.left + 8)) + "px";
      const mh2 = menuEl.getBoundingClientRect().height;
      const mid = br.top + br.height / 2 - pr.top;
      const top = Math.min(Math.max(4, mid - mh2 / 2), Math.max(4, pr.height - mh2 - 4));
      menuEl.style.top = Math.round(top) + "px";
    } else if (br.height && br.top - pr.top < pr.height / 2) {
      // A button in the TOP half drops the menu below itself.
      menuEl.style.bottom = "auto";
      menuEl.style.top = Math.round(br.bottom - pr.top + 6) + "px";
      menuEl.style.maxHeight = Math.max(96, Math.round(pr.bottom - br.bottom - 12)) + "px";
    }
    // …and the same care sideways, which it never had. The menu hangs to the
    // LEFT of a right-aligned anchor, and the anchor is draggable: park the
    // button near the left edge and the menu opened off the side of the
    // player, most of it outside the picture. The height audit above was
    // written after a review caught the vertical version of this; nothing had
    // ever measured the horizontal one, because no test could open this menu
    // in a player at all until menu-locales.js.
    const mw = menuEl.getBoundingClientRect().width;
    const r0 = parseFloat(menuEl.style.right) || 0;
    const spill = mw + r0 - (pr.width - 4);
    if (spill > 0) menuEl.style.right = Math.max(4, r0 - spill) + "px";
  }

  function onDocMouseDownForMenu(e) {
    if (!menuEl) return;
    if (menuEl.contains(e.target)) return;
    if (moreEl && moreEl.contains(e.target)) return;   // the arrow itself toggles
    closeMenu();
  }
  document.addEventListener("mousedown", onDocMouseDownForMenu, true);
  // Escape closes it too. The menu is a popup over the picture and everything
  // else that behaves like one in this extension: the popup's two inline
  // panels, the engine tip: already answers Escape; this one only closed by
  // clicking elsewhere, which on a video means clicking the video.
  // NOT the summary panel: closing that by accident throws away something the
  // reader may have paid for, and leaving it out is a decision, not an
  // oversight.
  function onKeyDownForMenu(e) {
    if (orphaned || !menuEl) return;
    if (e.key !== "Escape" && e.key !== "Esc") return;
    // The BUTTON gets the focus back. It used to be the arrow: a span,
    // which cannot take focus at all, so focus() did nothing and the keyboard
    // fell back to the document and had to start over.
    closeMenu();
    try { if (toggleBtn) toggleBtn.focus(); } catch (_e2) { /* ignore */ }
    e.stopPropagation();
  }
  document.addEventListener("keydown", onKeyDownForMenu, true);

  // ---- transcript ------------------------------------------------------------
  // Every line of the track in a panel inside the player: the original, its
  // translation once there is one, the current line highlighted and kept in
  // view. A click on a line jumps there; the search box filters. Opening it
  // closes the summary and the other way round (they share the corner).
  let txEl = null, txListEl = null, txRows = null, txActive = -1, txUserAt = 0, txQuery = "", txFillAt = 0;
  let txAutoScrollUntil = 0, txCopyBtn = null, txCopyTimer = null;
  function txClose() {
    if (txCopyTimer) { clearTimeout(txCopyTimer); txCopyTimer = null; }
    if (txEl) { try { txEl.remove(); } catch (_e) { /* ignore */ } }
    txEl = null; txListEl = null; txRows = null; txActive = -1; txQuery = ""; txCopyBtn = null;
  }
  // The translation of one cue, from whichever source the overlay uses, or ""
  // while there is none yet. A sentence group shows on its first cue only.
  function txTrans(idx) {
    const c = cueList && cueList[idx];
    if (!c || cueSameLang) return "";
    if (cueAligned && typeof c.trans === "string" && c.trans) {
      return isStrandedMark(c.trans, c.text) ? "" : dedupeTrans(c.trans, c.text);
    }
    if (tcueList && cueAligned === false) {
      const m = nearestTcue(c.start);
      if (m) return isStrandedMark(m.text, c.text) ? "" : dedupeTrans(m.text, c.text);
    }
    const per = transCache.get(cueVideoId + " " + idx);
    if (per !== undefined) return dedupeTrans(per, c.text);
    const g = (cueToGroup && cueToGroup[idx] != null) ? cueToGroup[idx] : -1;
    if (g >= 0 && sentGroups && sentGroups[g] && sentGroups[g].startIdx === idx) {
      const gc = transCache.get(groupKey(g));
      if (gc) return gc;
    }
    return "";
  }
  function txSeek(idx) {
    const c = cueList && cueList[idx];
    if (!c) return;
    shadowDone = -1;
    shadowHold = -1;
    SITE.seek(Math.max(0, (c.start || 0) / 1000 + 0.05));
  }
  function txFill(from, to) {
    if (!txRows) return;
    for (let i = Math.max(0, from); i <= Math.min(txRows.length - 1, to); i++) {
      const r = txRows[i];
      if (!r || r.tr.textContent) continue;
      const tr = txTrans(i);
      if (tr) r.tr.textContent = tr;
    }
  }
  function txFilter() {
    if (!txRows) return;
    const q = txQuery.toLowerCase();
    let shown = 0;
    for (const r of txRows) {
      if (!r) continue;
      const hit = !q || r.row.textContent.toLowerCase().indexOf(q) >= 0;
      r.row.hidden = !hit;
      if (hit) shown++;
    }
    const none = txEl && txEl.querySelector(".ytds-tx-none");
    if (none) none.hidden = shown > 0;
    if (txCopyBtn) txCopyBtn.disabled = shown === 0;
  }
  // The lines the panel shows (all, or what the search found), each with its
  // time and the translation it has so far.
  async function txCopyText() {
    if (!txRows) return false;
    txFill(0, txRows.length - 1);
    const out = [];
    for (const r of txRows) {
      if (!r || r.row.hidden) continue;
      const o = r.row.querySelector(".ytds-tx-o"), at = r.row.querySelector(".ytds-tx-at");
      out.push(at.textContent + "  " + o.textContent + (r.tr.textContent ? "\n" + r.tr.textContent : ""));
    }
    if (!out.length) return false;
    const text = out.join("\n") + "\n";
    try { await navigator.clipboard.writeText(text); return true; } catch (_e) { /* the old way below */ }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0";
    (txEl || document.body).appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_e) { ok = false; }
    ta.remove();
    return ok;
  }
  function txScrollTo(idx) {
    const r = txRows && txRows[idx];
    if (!r || !txListEl || r.row.hidden) return;
    txAutoScrollUntil = Date.now() + 250;
    txListEl.scrollTop = Math.max(0, r.row.offsetTop - txListEl.clientHeight / 2 + r.row.offsetHeight / 2);
  }
  function txOnCue(idx) {
    if (!txRows) return;
    if (txActive >= 0 && txRows[txActive]) txRows[txActive].row.classList.remove("ytds-tx-on");
    txActive = idx;
    const r = txRows[idx];
    if (r) r.row.classList.add("ytds-tx-on");
    txFill(idx - 4, idx + 40);
    // The reader scrolled or is searching: leave the list where they put it.
    if (!txQuery && Date.now() - txUserAt > 4000) txScrollTo(idx);
  }
  function txBuild() {
    if (!txEl || !txListEl) return;
    txListEl.textContent = "";
    txRows = [];
    txActive = -1;
    if (!cueList || !cueList.length) {
      txListEl.appendChild(sumNode("p", "ytds-tx-empty", settings.enabled
        ? ct("txEmpty", "No subtitles to list for this video yet.")
        : ct("sumNeedSubs", "Turn the subtitles on first.")));
      if (txCopyBtn) txCopyBtn.disabled = true;
      return;
    }
    const frag = document.createDocumentFragment();
    const lang = trackLang();
    cueList.forEach((c, i) => {
      const text = String(c.text || "").replace(/\s*\n\s*/g, " ").trim();
      if (!text) { txRows.push(null); return; }
      const row = sumNode("div", "ytds-tx-row");
      row.dataset.i = String(i);
      row.setAttribute("role", "button");
      row.tabIndex = 0;
      const stamp = sumNode("span", "ytds-tx-at", sumStamp((c.start || 0) / 1000));
      const body = sumNode("div", "ytds-tx-text");
      const o = sumNode("div", "ytds-tx-o", text);
      if (lang) o.lang = lang;
      const tr = sumNode("div", "ytds-tx-tr", txTrans(i));
      body.append(o, tr);
      row.append(stamp, body);
      frag.appendChild(row);
      txRows.push({ row, tr });
    });
    txListEl.appendChild(frag);
    const none = sumNode("p", "ytds-tx-none", ct("txNoMatch", "Nothing matches."));
    none.hidden = true;
    txListEl.appendChild(none);
    txFilter();
    const v = getVideo();
    const idx = v ? activeCueIdxAt(v.currentTime * 1000) : -1;
    if (idx >= 0) { txUserAt = 0; txOnCue(idx); }
  }
  function openTranscript() {
    const player = getPlayer();
    if (!player) return;
    if (txEl && txEl.isConnected) { txClose(); return; }
    sumClose();
    txEl = sumNode("div", "ytds-sum ytds-tx");
    txEl.addEventListener("mousedown", (e) => e.stopPropagation());
    swallowClicks(txEl);
    // Keys typed into the search box are the box's, not the player's
    // (space, f, m and the arrows all mean something to the site).
    for (const ev of ["keydown", "keyup", "keypress"]) {
      txEl.addEventListener(ev, (e) => {
        if (e.key === "Escape" && ev === "keydown") { txClose(); e.stopPropagation(); return; }
        e.stopPropagation();
      });
    }
    txEl.addEventListener("wheel", () => { txUserAt = Date.now(); }, { passive: true });
    txEl.addEventListener("touchmove", () => { txUserAt = Date.now(); }, { passive: true });
    // Dragging the scrollbar and scrolling by key are the reader's too: only
    // the wheel and touch counted, so the list jumped back under both.
    txEl.addEventListener("keydown", (e) => {
      if (/^(Arrow|Page|Home|End|Tab)/.test(e.key || "")) txUserAt = Date.now();
    }, true);
    txEl.tabIndex = -1;
    txEl.setAttribute("role", "region");
    txEl.setAttribute("aria-label", ct("menuTranscript", "Transcript"));
    const head = sumNode("div", "ytds-sum-head");
    head.appendChild(sumNode("span", "ytds-sum-title", ct("menuTranscript", "Transcript")));
    const copy = sumNode("button", "ytds-tx-copy", ct("txCopy", "Copy"));
    copy.type = "button";
    txCopyBtn = copy;
    copy.addEventListener("click", () => {
      if (copy.disabled) return;
      txCopyText().then((ok) => {
        if (txCopyBtn !== copy) return;
        copy.textContent = ok ? ct("txCopied", "Copied") : ct("txCopyFailed", "Could not copy");
        if (txCopyTimer) clearTimeout(txCopyTimer);
        txCopyTimer = setTimeout(() => {
          txCopyTimer = null;
          if (txCopyBtn === copy) copy.textContent = ct("txCopy", "Copy");
        }, 1600);
      });
    });
    head.appendChild(copy);
    const close = sumNode("button", "ytds-sum-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", ct("sumClose", "Close"));
    close.addEventListener("click", txClose);
    head.appendChild(close);
    const search = document.createElement("input");
    search.type = "search";
    search.className = "ytds-tx-search";
    search.placeholder = ct("txSearch", "Search the transcript");
    search.setAttribute("aria-label", search.placeholder);
    search.addEventListener("input", () => {
      txQuery = search.value.trim();
      txFilter();
      if (!txQuery && txActive >= 0) txScrollTo(txActive);
    });
    txListEl = sumNode("div", "ytds-tx-list");
    txListEl.tabIndex = 0;                    // scrollable by keyboard
    txListEl.addEventListener("scroll", () => {
      if (Date.now() > txAutoScrollUntil) txUserAt = Date.now();
    }, { passive: true });
    txListEl.addEventListener("click", (e) => {
      const row = e.target && e.target.closest && e.target.closest(".ytds-tx-row");
      if (!row) return;
      txUserAt = 0;
      txSeek(+row.dataset.i);
    });
    // Enter or Space on a row jumps there, like a click; neither reaches the
    // player (Space would also pause it).
    txListEl.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const row = e.target && e.target.closest && e.target.closest(".ytds-tx-row");
      if (!row) return;
      e.preventDefault();
      e.stopPropagation();
      txUserAt = 0;
      txSeek(+row.dataset.i);
    });
    txEl.append(head, search, txListEl);
    player.appendChild(txEl);
    txBuild();
    try { txEl.focus({ preventScroll: true }); } catch (_e) { /* ignore */ }
  }

  // ---- shadowing and study keys ----------------------------------------------
  // shadowPause: the video stops at the end of every line, so it can be said
  // back; play goes on to the next line. studyKeys (opt-in, the sites own most
  // letters): A the line before, R this line again, D the next line, by key
  // position, so they sit in the same place on any keyboard layout.
  let shadowDone = -1;
  // The line the video stopped on. A tick can land just past its end (2x
  // speed, a throttled tab), where the playhead already sits in the next
  // line: that line must not take the screen while the video waits for the
  // reader to say this one back.
  let shadowHold = -1;
  function shadowTick(video, t) {
    if (shadowHold >= 0) {
      const h = cueList && cueList[shadowHold];
      const hEnd = h ? (h.end != null ? h.end : (h.start || 0) + (h.dur || 0)) : 0;
      if (video.paused && h && Math.abs(t - hEnd) < 1500) return true;
      shadowHold = -1;
    }
    if (!settings.shadowPause || activeCueIdx < 0 || !cueList || video.paused) return false;
    if (shadowDone === activeCueIdx) return false;
    const c = cueList[activeCueIdx];
    if (!c) return false;
    const end = c.end != null ? c.end : (c.start || 0) + (c.dur || 0);
    if (!(end > 0) || t < end - 160 || t > end + 800) return false;
    shadowDone = activeCueIdx;
    shadowHold = activeCueIdx;
    try { video.pause(); } catch (_e) { /* ignore */ }
    return true;
  }
  function studyJump(step) {
    const video = getVideo();
    if (!video || !cueList || !cueList.length) return;
    const t = video.currentTime * 1000;
    let idx = activeCueIdx >= 0 ? activeCueIdx : activeCueIdxAt(t);
    if (step === 0 && idx < 0) {
      // In the gap after a line, "again" means the line that just ended.
      for (let k = cueList.length - 1; k >= 0; k--) {
        if (cueList[k].start <= t && String(cueList[k].text || "").trim()) { idx = k; break; }
      }
      if (idx < 0) return;
    }
    if (idx < 0) {
      // Between lines: "next" is the first line after now, "previous" the last
      // one before it. After the last line there is no next: stay put.
      const nx = cueList.findIndex((c) => c.start > t);
      if (step < 0) idx = nx < 0 ? cueList.length : nx;
      else if (nx < 0) return;
      else { idx = nx; step = 0; }
    }
    let j = idx + step;
    while (j >= 0 && j < cueList.length && !String(cueList[j].text || "").trim()) j += step || 1;
    if (j < 0 || j >= cueList.length) return;
    shadowDone = -1;
    shadowHold = -1;
    SITE.seek(Math.max(0, (cueList[j].start || 0) / 1000 + 0.05));
    if (video.paused) video.play().catch(() => {});
  }
  function typingTarget(e) {
    const el = (e.composedPath && e.composedPath()[0]) || e.target;
    if (!el || !el.tagName) return false;
    return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.isContentEditable;
  }
  function onStudyKey(e) {
    if (orphaned) return;
    if ((e.key === "Escape" || e.key === "Esc") && phrasePinned) {
      // Ours: the site's own Escape (leave the player, close its panel) must
      // not fire as well.
      e.stopPropagation();
      hideWordCard();
      return;
    }
    if (!settings.studyKeys || !settings.enabled || !cueList) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat || typingTarget(e)) return;
    const step = e.code === "KeyA" ? -1 : e.code === "KeyR" ? 0 : e.code === "KeyD" ? 1 : null;
    if (step === null || !getVideo()) return;
    e.preventDefault();
    e.stopPropagation();
    studyJump(step);
  }
  window.addEventListener("keydown", onStudyKey, true);

  // ---- in-player quick toggle (YouTube control bar) ------------------------
  // A small button in the player's right-controls that flips the whole
  // extension on/off without opening the popup: handy when a video has
  // burned-in subtitles and the overlay would just overlap them.
  let toggleBtn = null;
  let controlsObserver = null;
  let controlsObserved = null;   // the element it is bound to

  function ensureToggleButton(retries) {
    // A retry can still be pending from before the reload: the controls were
    // not ready yet, and it must not put a dead button into a player the live
    // script has already taken over.
    if (orphaned) return;
    const player = getPlayer();
    const rc = SITE.toggleButtonHost(player);
    if (!rc) {                              // controls not ready yet: retry briefly
      if (retries > 0) setTimeout(() => ensureToggleButton(retries - 1), 500);
      return;
    }
    if (toggleBtn && toggleBtn.isConnected) {
      // Fullscreen (or the site) handed us a different player: the button
      // goes with it, or it stays outside the fullscreen element, unseen.
      if (rc.classList && rc.classList.contains("ytds-floatbar") && toggleBtn.parentNode !== rc) {
        const old = toggleBtn.parentNode;
        rc.appendChild(toggleBtn);
        if (old && old !== rc && old.classList && old.classList.contains("ytds-floatbar") && !old.children.length) old.remove();
      }
      updateToggleState();
      return;
    }
    toggleBtn = document.createElement("button");
    toggleBtn.className = SITE.toggleButtonClass + " ytds-toggle";
    toggleBtn.type = "button";
    toggleBtn.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<rect x="2.6" y="5.5" width="18.8" height="13" rx="2.6" fill="none" ' +
      'stroke="currentColor" stroke-width="1.8"></rect>' +
      '<rect x="5.6" y="9.2" width="7" height="1.8" rx="0.9" fill="currentColor"></rect>' +
      '<rect x="5.6" y="13" width="11" height="1.8" rx="0.9" fill="currentColor"></rect>' +
      "</svg>";
    toggleBtn.addEventListener("click", onToggleClick, true);
    // The arrow is a second control living inside one button, which the
    // pointer can aim at and the keyboard cannot: Tab lands on the button and
    // Enter always means "toggle subtitles". So the button says out loud that
    // a menu hangs off it, and answers the keys a menu button is expected to
    // answer. Nothing here changes what a click does.
    toggleBtn.setAttribute("aria-haspopup", "menu");
    toggleBtn.setAttribute("aria-expanded", "false");
    toggleBtn.addEventListener("keydown", onToggleKeyDown);
    moreEl = document.createElement("span");
    moreEl.className = "ytds-toggle-more";
    moreEl.textContent = "▾";
    // No listener of its own: onToggleClick runs in the CAPTURE phase on the
    // button, so it sees the arrow's clicks first and routes them to the menu.
    toggleBtn.appendChild(moreEl);
    rc.insertBefore(toggleBtn, rc.firstChild);   // leftmost of the right group
    updateToggleState();
    observeControls(rc);
  }

  function onToggleClick(e) {
    e.preventDefault();
    e.stopPropagation();
    if (moreEl && (e.target === moreEl || moreEl.contains(e.target))) {
      if (menuEl) closeMenu(); else openMenu();
      return;
    }
    // Instant button feedback, overlay added/removed at once, YouTube CC to
    // match, and only for this site (see setOnHere).
    setOnHere(!settings.enabled);
  }

  // ArrowDown / ArrowUp / Alt+ArrowDown open it, the way a menu button is
  // expected to. None of the three did anything on this button before, so a
  // reader who never uses the menu loses nothing. Focus goes to the first row
  // only on this path: a mouse user's focus should stay where they left it.
  function onToggleKeyDown(e) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Down" && e.key !== "Up") return;
    e.preventDefault();
    e.stopPropagation();          // the player reads arrows as seek/volume
    if (!menuEl) openMenu();
    const first = menuEl && menuEl.querySelector(".ytds-mi");
    if (first) { try { first.focus(); } catch (_e) { /* ignore */ } }
  }

  // ---- a live broadcast ------------------------------------------------------
  // The page side says when the video on screen is being broadcast right now.
  // There is no finished subtitle track to translate then, and none of the
  // usual advice (turn the subtitles on, read the picture, load a file) helps,
  // so Subtwin says so once, steps aside and leaves the site's own captions
  // visible. When the broadcast ends and the recording plays, it starts again.
  let liveVid = "";                    // the video id that is live, "" when none
  const liveTold = new Set();
  function liveNow() { return !!liveVid && liveVid === currentVideoId; }
  function onLive(d) {
    if (d.videoId && d.videoId !== currentVideoId) return;
    if (!d.live) {
      if (!liveVid) return;
      liveVid = "";
      hideNotice();
      applyStateToDom();
      syncCaptions();
      return;
    }
    if (liveNow()) return;
    liveVid = currentVideoId;
    applyStateToDom(false);
    // Captions we pressed on a moment ago, before the player had said "live".
    restoreCaptionsIfWeEnabled();
    hideNotice();
    if (!liveTold.has(liveVid)) {
      liveTold.add(liveVid);
      sayLive();
    }
    paintSourceInfo();
  }
  function sayLive() {
    showNotice(ct("liveNotice", "This is a live video. Subtwin doesn't support live subtitles. It works again once the recording is up."), false, 12000);
  }

  function updateToggleState() {
    if (!toggleBtn) return;
    const on = !!settings.enabled;
    toggleBtn.classList.toggle("ytds-on", on);
    toggleBtn.setAttribute("aria-pressed", on ? "true" : "false");
    const label =
      (on ? t("toggleTurnOff", "关闭双语字幕") : t("toggleTurnOn", "开启双语字幕")) +
      " (Subtwin)";
    toggleBtn.setAttribute("aria-label", label);
    toggleBtn.title = label;
  }

  // Re-inject the button if YouTube ever rebuilds/clears its right-controls.
  // Bound to whichever control bar exists NOW: YouTube rebuilds this element,
  // and moving between a watch page and a short swaps the player outright. The
  // guard used to be "already observing, nothing to do", which left the
  // observer watching an element no longer on the page, so on the second
  // player the watchdog that puts our button back was quietly not running.
  // Same shape liftObserver already uses.
  function observeControls(rc) {
    if (controlsObserver && controlsObserved === rc) return;
    if (controlsObserver) controlsObserver.disconnect();
    controlsObserved = rc;
    controlsObserver = new MutationObserver(() => {
      if (!toggleBtn || !toggleBtn.isConnected) {
        toggleBtn = null;
        closeMenu();               // its anchor just went; coordinates are stale
        ensureToggleButton(0);
      }
    });
    controlsObserver.observe(rc, { childList: true });
  }

  // Netflix and Crunchyroll rebuild their player in place (Crunchyroll on an
  // audio switch, which loads the dub as another episode): the floating bar
  // went with the old player and nothing put it back, since the observer
  // above watches the bar itself. A slow check puts the button, and the
  // overlay, back into whatever player is on the page now.
  let playerWatchTimer = 0;
  if (SITE.id !== "youtube") {
    playerWatchTimer = setInterval(() => {
      if (orphaned || document.hidden || !isVideoPage()) return;
      if (!toggleBtn || !toggleBtn.isConnected) {
        toggleBtn = null;
        closeMenu();
        ensureToggleButton(0);
      }
      const p = getPlayer();
      if (settings.enabled && overlay && p && overlay.parentElement !== p) ensureOverlay();
    }, 1500);
  }

  // ---- auto-enable YouTube's caption track ---------------------------------
  // The overlay needs the player to actually FETCH a timedtext track (that is
  // how inject.js gets the pot-bearing URL). So when the extension is on we turn
  // YouTube's CC on for the user by clicking the native button; turning the
  // extension off restores it, but only if WE were the ones who turned it on.
  let weEnabledCC = false;

  function ensureCaptionsOn(retries) {
    if (orphaned || !settings.enabled || liveNow()) return;
    // Scope to the ACTIVE player: a shorts page keeps a hidden #movie_player
    // whose CC button must not be clicked (it toggles the wrong player). The
    // chromeless shorts player has no CC button at all: retries simply lapse
    // and inject.js nudges the captions module instead.
    const player = getPlayer();
    const cc = SITE.ccButton(player);
    if (!cc || cc.getAttribute("aria-pressed") === null) {
      if (retries > 0) setTimeout(() => ensureCaptionsOn(retries - 1), 600);
      return;                                   // button / state not ready yet
    }
    if (cc.getAttribute("aria-disabled") === "true") {
      // Disabled is often TRANSIENT: on a cold page load YouTube keeps the CC
      // button disabled until the video's track list arrives, several seconds
      // after the button exists. Treating that as "no captions on this video"
      // made auto-enable give up on cold loads (SPA navs were fast enough to
      // never hit it). Keep retrying within the window; a video with genuinely
      // no track just lets the retries lapse: clicking never happens either way.
      if (retries > 0) setTimeout(() => ensureCaptionsOn(retries - 1), 600);
      return;
    }
    if (cc.getAttribute("aria-pressed") !== "true") {
      cc.click();
      weEnabledCC = true;
    }
  }

  function restoreCaptionsIfWeEnabled() {
    if (!weEnabledCC) return;
    weEnabledCC = false;
    const player = getPlayer();
    const cc = SITE.ccButton(player);
    if (cc && cc.getAttribute("aria-pressed") === "true") cc.click();
  }

  function syncCaptions() {
    // 20 × 600ms ≈ 12s window: covers slow cold loads where the CC button
    // stays aria-disabled for several seconds while the track list loads.
    if (settings.enabled) ensureCaptionsOn(20);
    else restoreCaptionsIfWeEnabled();
  }

  // =========================================================================
  // CUE MODE
  // =========================================================================

  // binary search: greatest index whose start <= t. -1 if none.
  function findCueIdx(t) {
    if (!cueList || !cueList.length) return -1;
    let lo = 0, hi = cueList.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cueList[mid].start <= t) { ans = mid; lo = mid + 1; }
      else { hi = mid - 1; }
    }
    return ans;
  }

  // Find the cue active at time t, tolerant of overlapping/zero-dur cues.
  // findCueIdx gives the greatest-start candidate; if t is past that cue's
  // effective end we walk back to catch an earlier, longer cue still covering t
  // before declaring a gap. Returns the cue index or -1.
  function activeCueIdxAt(t) {
    let idx = findCueIdx(t);
    if (idx < 0) return -1;
    // Walk back over earlier cues whose (sorted) start <= t in case a longer
    // earlier cue still covers t. Bounded scan keeps this cheap.
    for (let i = idx; i >= 0; i--) {
      const c = cueList[i];
      if (t < c.end) return i;       // c covers t (end is the effective end)
      // If even the latest-starting candidate (i === idx) has ended, an
      // earlier cue might still be open (overlap); keep walking a small window.
      if (idx - i > 8) break;        // safety bound; cues rarely overlap deeply
    }
    return -1;                        // genuine gap
  }

  function startCueLoop() {
    stopCueLoop();
    shadowDone = -1;
    shadowHold = -1;
    activeCueIdx = -1;
    activeGroupIdx = -1;
    clearPendingTimer();
    cueEpoch++;                       // invalidate any in-flight gtx callbacks
    ensureOverlay();
    // Clear any leftover text (e.g. last scraped fallback line, or a previous
    // cue) so a start during a gap does not leave a stale line on screen.
    setOriginal("");
    setTranslation("", "");
    cueTimer = setInterval(cueTick, 120);
    cueTick();                        // render the active cue NOW (no blank frame)
  }

  function stopCueLoop() {
    if (cueTimer) { clearInterval(cueTimer); cueTimer = null; }
    clearPairHold();
    activeCueIdx = -1;
  }

  // ---- read-aloud playback --------------------------------------------------
  // Speaks the translation line the overlay is showing, one sentence at a time.
  // The rules are the honest ones from the design round, in code order below:
  // a line whose translation is not ready WHEN ITS CUE STARTS is skipped, never
  // caught up on (a late voice is a wrong voice); leaving the video drops
  // everything; the player's own audio is ducked through inject.js while a
  // line is speaking, and politely restored. The worker does the synthesis and
  // the byte cache: this side only decides WHEN, and holds one Audio at a time.
  // How long a decoded line may take to report how long it is. These are blob
  // URLs already in memory, so this is not a slow decode allowance: it is the
  // point past which the decode is not going to happen and the bytes have to
  // go back.
  const TTS_META_MS = 4000;
  // How long a locally spoken line may run before we stop believing that
  // `end` is coming. Generous on purpose: releasing the duck late is a
  // second of quiet video, releasing it early talks over the speaker.
  const TTS_LOCAL_MIN_MS = 2500;
  const TTS_LOCAL_MAX_MS = 30000;
  // How long to wait for the voice to BEGIN, which is a different question
  // from how long a line takes to say. The ceiling above covers a long spoken
  // line; using it here too meant a line that never made a sound at all held
  // the video quiet for half a minute. Ten seconds is generous for the slowest
  // of these (Chrome's own network-backed voices fetch their audio) and a
  // local voice that has not started by then is not going to.
  const TTS_LOCAL_START_MS = 10000;
  // Milliseconds a character is worth. An estimate, not a measurement: it has
  // to cover the slowest of the languages this reads, which are the CJK ones
  // at roughly four to five characters a second, so it is far too generous for
  // a Latin line. That is the right direction to be wrong in: the ceiling
  // catches the long ones, and holding the video quiet a moment too long is a
  // smaller fault than talking over the voice.
  const TTS_LOCAL_PER_CHAR_MS = 240;
  // …but that ceiling is the wrong RULER for sizing. 240ms/char is a
  // Chinese/Japanese pace; a Latin, Cyrillic, Greek or Arabic line is read
  // about three times as fast, and sizing it against 240 called nearly every
  // English line "does not fit": the picture sat at 0.85× of the viewer's
  // speed for the whole video (D156). The ruler is seeded per script and then
  // learned from this machine's own finished lines (start→end, whole
  // utterances only), biased long: a cut tail costs more than a late release.
  const TTS_LOCAL_PER_CHAR_MS_LATIN = 80;
  const ttsLocalCharEma = { cjk: 0, other: 0 };
  const ttsScriptClass = (text) =>
    /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u0e00-\u0e7f]/.test(String(text || "")) ? "cjk" : "other";
  function ttsLocalCharMs(text) {
    const cls = ttsScriptClass(text);
    const seed = cls === "cjk" ? TTS_LOCAL_PER_CHAR_MS : TTS_LOCAL_PER_CHAR_MS_LATIN;
    const ema = ttsLocalCharEma[cls];
    return ema ? Math.max(seed * 0.5, Math.min(seed * 2, ema * 1.15)) : seed;
  }
  function ttsLocalCharLearn(text, realMs, rate) {
    const len = String(text || "").length;
    if (len < 6 || !(realMs > 0)) return;          // too short to say anything about the voice
    const cls = ttsScriptClass(text);
    const seed = cls === "cjk" ? TTS_LOCAL_PER_CHAR_MS : TTS_LOCAL_PER_CHAR_MS_LATIN;
    const per = realMs * (rate > 0 ? rate : 1) / len;
    // A real voice lands within a band around the seed (CJK 120–600 ms a
    // character, Latin 40–200). A sample outside it: an `end` that fired
    // early, a line cut off, a synthetic voice in a test rig: teaches
    // nothing, and the first honest sample only nudges the seed: one line is
    // not a measurement of the voice.
    if (per < seed * 0.5 || per > seed * 2.5) return;
    const cur = ttsLocalCharEma[cls] || seed;
    ttsLocalCharEma[cls] = cur * 0.7 + per * 0.3;
  }
  // How long a finishing line may hold the next one back. The audio path has
  // had this from the start (400ms, measured remaining); here the remaining
  // is an ESTIMATE, so the window is slightly wider to absorb its error.
  const TTS_LOCAL_GRACE_MS = 500;
  // The speak()→start hole of Chrome's NETWORKED built-in voices (D34): a
  // conservative default until a real measurement exists, then a moving
  // average, capped: past the cap it is the never-begins watchdog's problem.
  const TTS_LOCAL_NET_PENALTY_MS = 1200;
  const TTS_LOCAL_NET_PENALTY_MAX = 3000;
  let ttsLocalNetEma = 0;       // reset when the voice or provider changes
  let localTimer = 0;
  // Lines decoded but not yet on air, by cue index. Their bytes live in a
  // closure inside ttsPlay, so this is the only handle anything else has on
  // them: ttsStop uses it to empty the room, and each new line uses it to
  // free the ones it has just made pointless.
  const ttsPendingRelease = new Map();
  let ttsEpoch = 0;             // bumped on stop: any in-flight reply is stale
  let ttsAudio = null;
  // Whether the video was paused the last time we looked. The voice follows
  // the video: pausing means stop, not "finish the sentence over a frozen
  // frame", and while it finished, the video's own sound stayed held down
  // underneath it. Polled rather than listened for, because the element is
  // replaced on every navigation and a listener would have to be re-attached
  // each time; the cue loop already has the element in its hand every 120ms.
  let ttsPausedWith = false;
  let ttsBlobUrl = "";
  let ttsSpokenIdx = -1;        // last cue index we started speaking
  // Skips charged against the sentence currently on screen, so a claim that
  // lands late can take them back. "Skipped" is a verdict, and at cue start
  // it is only provisional: the words may still arrive with time to spare.
  // Billing at the start and speaking anyway left the popup calling a line it
  // had just read "skipped" (measured in the rig).
  let ttsSkipGroup = -1;        // which group the provisional skips belong to
  let ttsSkipCharged = 0;       // how many were charged against it
  // Synthesis runs ahead of playback: idx -> { text, audio, url, bytes }.
  // One line ahead (which is what this was) is only enough while every line
  // is long. On a run of short cues the answer for line N+1 lands after its
  // cue has already gone by, and the run goes quiet; that is the shape the
  // real-device report described, and the reason B2 exists. Several lines
  // ahead absorbs it.
  //
  // The three numbers below are what stop it being unbounded, and they are
  // caps rather than targets: the window is as deep as the caps allow.
  // How far ahead to look, in SECONDS OF VIDEO, not in cues. A cue is the
  // wrong unit for a buffer: a sentence spans about three of them, so "six
  // cues" was two sentences in group mode, about fourteen seconds, while the
  // translation beside it was already warmed twenty-eight seconds out
  // (PREFETCH_GROUPS) and in whole-track mode the entire track is in hand. The
  // thing that decides whether a line is ever waited for is how many seconds
  // of speech are ready, so that is what this counts.
  //
  // It is a REACH, not a budget: the caps below still decide how much is
  // actually held and how much is in flight, and a deep backoff still sheds
  // the lot. What this changes is that the reach no longer shrinks to nothing
  // exactly where the sentences are longest.
  const TTS_AHEAD_MS = 45000;
  const TTS_AHEAD_CUES = 60;             // ceiling, so a track of 0.2s cues ends
  const TTS_AHEAD_MAX = 10;              // decoded lines held at once
  const TTS_AHEAD_BYTES = 4 * 1024 * 1024;
  const TTS_AHEAD_INFLIGHT = 3;          // synthesis requests in the air at once
  let ttsAhead = new Map();
  // idx -> { token, text } for the request in flight for it. A Set could not
  // tell two requests for the same index apart, and there can be two: an index
  // pruned when the window moved, then asked for again when it moved back.
  // The first reply's `delete` then freed the SECOND one's slot.
  // The text is here so the fill can see what is already ON THE WAY: a sentence
  // group hands the same words to several cues, and a request still in the air
  // used to be invisible to that check: the cue after it was bought a second
  // copy of the sentence being fetched.
  let ttsAheadAsking = new Map();
  let ttsAskSeq = 0;
  let ttsAheadBytes = 0;
  // The browser's own voices answer "say this yourself" and never send
  // bytes, so nothing can be held ahead for them. Learned from the first
  // reply rather than read from settings: the reply is the only place that
  // knows, and it is what the window would have stored.
  let ttsAheadOff = false;
  // The text of the line last put on air. A sentence group hands the SAME
  // translation to every cue in it, so speaking per cue reads one sentence
  // two or three times over.
  let ttsSpokenText = "";
  let ttsSpoken = 0;            // lines spoken on THIS video (popup status)
  // Why the last line stayed silent, as a provider error code. Silence used to
  // be reported only as a rising skip count, on the assumption that anyone who
  // changed provider had just seen the options page test it: no longer true
  // now that the popup switches provider by picking a voice. A stored key is
  // not a working one: the key is saved before the test runs, so "saved" also
  // covers "saved, then the test said no region".
  let ttsErr = "";
  // How many lines in a row have failed since the last one that spoke. A
  // provider that works and then stops: an account running out of quota
  // halfway through: used to be invisible: the status line only spoke up
  // when NOTHING had ever worked, so one good line at the start bought the
  // rest of the video silence.
  //
  // One is the threshold, decided 2026-08-23. It was two for a day, on the
  // reasoning that one bad line is a hiccup the counts already cover. Two
  // things settled it the other way: the counts are now shown ALONGSIDE the
  // reason rather than replaced by it, so saying why costs nothing; and this
  // card is not on screen continuously: a fault that clears before anyone
  // opens the popup is never seen, and one that IS seen is true. Staying
  // quiet through the first failure reads as dropping a line and not
  // admitting it.
  let ttsFailRun = 0;
  const TTS_FAIL_RUN_LOUD = 1;
  // The chosen voice service keeps failing (no key, a refused key, no audio,
  // the network): the browser's own voice reads instead, so Spoken Captions
  // does not fall silent. For this video only, and until the voice settings
  // change; the reader's choice in Settings is left as it is.
  let ttsLocalFallback = false;
  const TTS_FALLBACK_AFTER = 2;           // failures in a row before it steps in
  // Called right after a voice service's failure was counted (the keyless
  // browser voice never answers with one: the worker hands it back as "say
  // this yourself"). True when it has just switched to the browser voice; the
  // caller then reads its own line with it.
  function ttsMaybeFallback(code) {
    if (ttsLocalFallback || !window.speechSynthesis) return false;
    const sure = code === "noKey" || code === "noProvider" || code === "badBaseUrl";
    if (!sure && ttsFailRun < TTS_FALLBACK_AFTER) return false;
    ttsLocalFallback = true;
    ttsAheadOff = true;
    ttsAheadClear();
    showNotice(ct("ttsFallbackNotice",
      "Your Spoken Captions voice is not working right now, so the browser's own voice is reading instead. Check the voice service in Settings."),
    { label: ct("openOptions", "Settings"),
      run: () => extCall(() => chrome.runtime.sendMessage({ type: "openOptions" })) }, 15000);
    return true;
  }
  // This line's fit (the absolute video rate at which it would just fit), kept
  // only while it is on air so a live duck-depth change can carry it along.
  let ttsFit;
  // The USER'S playback rate: sampled only while no fit of ours is applied.
  // Sizing a line against the live playbackRate reads back our own slowdown:
  // with the video already held at 0.8 the next line computes "fits without
  // help", ships a duck with no fit, and inject: for whom no-fit means "this
  // line needs nothing": snaps the video back to full speed under it. Every
  // dense passage then alternates slow/normal and cuts tails (measured on
  // V6IItDAEtjs). Lines must be sized against the rate the user chose.
  // The viewer's own rate, and it comes from ONE place: inject, which is the
  // only side that knows whose hand moved the dial (采样器根修-方案 §三). It
  // used to be sampled off the element whenever no fit of ours was applied,
  // and that signal was wrong three ways: cruise keeps a fit on every line so
  // the sampler never opened; before the first line there was no sample at all
  // and the fallback read our own slowdown; and clearing a fit and inject
  // letting go of the rate are two different moments, so the ticks in between
  // wrote our rate down as the viewer's choice.
  let ttsUserBase = 0;          // 0 = not told yet
  // The absolute rate we last asked for (0 = we are asking for nothing). Set
  // optimistically the moment a duck goes out, then corrected by inject's
  // report: the element's own ratechange can beat the postMessage back.
  let ttsAsked = 0;
  // The duck currently on the wire pressed the original all the way to 0
  // (completeness deep-sink): such a duck is restored, never held.
  let ttsDuckZero = false;
  // What inject says it is holding right now (0 = it has let go). This is the
  // half the element cannot tell us: clearing a fit and the player actually
  // giving the rate back are two different moments, and the ticks in between
  // read exactly like a viewer who chose 0.85.
  let ttsHeld = 0;
  // Judging playhead jumps needs both clocks from the SAME tick: background
  // tabs clamp the poll to ~1s and 2× playback doubles the honest video
  // delta, so only |videoΔ − wallΔ×rate| means anything, never videoΔ alone.
  let ttsTickWall = 0;          // Date.now() at the last cueTick sample
  let ttsTickVid = -1;          // video ms at that sample; -1 = don't judge yet
  let ttsJumpCuts = 0;          // calibration count only: shown nowhere
  let ttsOverran = 0;           // lines the NEXT line's takeover cut short: recorded, not acted on
  // ---- bounded drift (the debt) --------------------------------------------
  // A dense passage asks for more speech than its cues can hold: measured on
  // V6IItDAEtjs, lines needed 2.4x to fit, while speech caps at 1.4x and the
  // video may only be slowed to 76% of the viewer's rate: 1.84x between them.
  // Past that the old answer was to cut the tail off, every time.
  //
  // The answer here is the one the offline dubbers use, made bounded: let a
  // line START LATE and pay the lateness back out of the gaps that follow.
  // The debt is how far behind the speech is running, in WALL-CLOCK ms: the
  // lag an ear hears. Video ms are worth more than wall ms whenever the video
  // is slowed (at 0.85x, 1200 video ms is 1.4s of waiting), so everything is
  // converted at the rate in force before it is compared with the cap.
  //
  // The cap is what stops "never cut" from becoming "always behind": 1200ms
  // covers one or two overrunning lines and is paid back within a couple of
  // roomy ones. Under it a line is never cut; at it, it is.
  const TTS_DEBT_MAX_MS = 1200;
  // A tlang SPAN may wait longer for the previous tail. Paired 1x runs
  // (2026-09-01, three segments): tlang cut 3/4/3 tails per 75s where gtx cut
  // none, and the cut rows were late=0 with 1612-2411ms of tail left: healthy
  // lines whose only fault was a neighbour that ran long, capped at 1200.
  // 2500 covers every one of those measured tails; the ledger (ttsDebtMs)
  // stays clamped at TTS_DEBT_MAX_MS, so sizing, the urgent tier and cruise
  // all keep their shipped numbers: the lateness a longer wait leaves behind
  // shows up in the NEXT line's measured lateNow and shrinks its wait, which
  // is the only backoff this needs (three-way review 2026-09-01: the flat-EXTRA
  // variant was rejected twice over for defeating exactly that decay).
  const TTS_SPAN_WAIT_MAX_MS = 2500;
  // Under this the debt is settled: no repayment pressure on the speech rate.
  const TTS_DEBT_CLEAR_MS = 150;
  // Cruise may not UNLOCK while this much is owed. Repayment shortens every
  // window, which deflates the need figure that cruise votes on, without this
  // the tightest passage would read as roomy, cruise would let the video back
  // to full speed, and the debt would run away.
  const TTS_DEBT_HOLD_MS = 200;
  // The last gear before a cut: past 60% of the cap, a line that still cannot
  // fit may speak at 1.55x. Not a new ceiling: 1.4x stays the comfortable
  // one, and this is a state, not a setting.
  const TTS_RATE_MAX = 1.4;
  const TTS_RATE_URGENT = 1.55;
  // What the two existing tiers can absorb between them before anything has
  // to be borrowed. Slowing the video is itself borrowed time, but borrowed
  // from the picture, which moves with the speech, so nothing falls behind and
  // nothing is owed. inject will not go below 76% of the viewer's rate
  // (inject.js), so 1.4x speech inside a 0.76x picture fits 1.84x of speech
  // into one cue with no debt at all. Only past THAT does drift start.
  const TTS_VIDEO_FLOOR = 0.76;
  // "Read everything" mode's hard floor: the picture may sink to a quarter of
  // the user's own rate for a line that needs it, never further (D114).
  const TTS_COMPLETE_FLOOR = 0.25;
  const TTS_FIT_CEILING = TTS_RATE_MAX / TTS_VIDEO_FLOOR;
  // The comfortable ceiling was tuned for 1x viewing and stayed ABSOLUTE while
  // the need it faces scales with the viewer's rate (ownNeed = dur*vRate/own):
  // at 2x the viewer already accepts 2x original audio, yet speech held at 1.4
  // cut the tail of ~84% of dense lines (measured 2026-08-31). So the ceiling
  // follows the rate, never below the tuned 1.4, never past 2.0 (time-stretch
  // beyond that turns choppy even with pitch preserved, and 2.0 already
  // matches the tempo the viewer chose). At <=1.4x every number is identical
  // to before (four-way review 2026-09-01, 4/4; the owner's own ask).
  function ttsRateMaxFor(vRate) {
    // Locked to the video: the voice never goes faster than the viewer's own
    // rate, so the only ways to fit a long line are the video slowdown, the
    // borrowed budget and, last, the cut. Speech is never sped up past it.
    if (settings.ttsFollowSpeed) return ttsLockedRate(vRate);
    return Math.min(2, Math.max(TTS_RATE_MAX, vRate || 1));
  }
  // Speech's resting speed. With ttsFollowSpeed on, the voice is LOCKED to
  // the viewer's own rate, for every engine (cloud audio and the browser's
  // own voices): 0.5x video means 0.5x speech, 1.5x means 1.5x. The first
  // cut only used the rate as a floor, so every line that needed a little
  // more speed to fit its cue got it, and at 0.75x a typical line still came
  // out near 1x. The owner's ask (2026-12-07) is exact: the voice speed is
  // the video speed. Clamped to what both engines accept comfortably.
  // Cloud audio plays through playbackRate with pitch preserved, so this
  // works the same for every provider, ElevenLabs included, whatever speed
  // range the provider's own API offers.
  const TTS_FOLLOW_MIN = 0.25;
  const TTS_FOLLOW_MAX = 4;
  function ttsLockedRate(vRate) {
    return Math.max(TTS_FOLLOW_MIN, Math.min(TTS_FOLLOW_MAX, vRate || 1));
  }
  function ttsBaseRateFor(vRate, cap) {
    if (!settings.ttsFollowSpeed) return 1;
    return ttsLockedRate(vRate);
  }
  // The viewer's rate changed (inject's report or the tick sampler). With the
  // voice locked to it, the line already on air moves with it at once rather
  // than at the next line. A browser voice cannot change speed mid-utterance;
  // its next line picks the new rate up.
  function ttsNoteUserBase(r) {
    if (!(r > 0)) return;
    const was = ttsUserBase;
    ttsUserBase = r;
    if (was && Math.abs(was - r) > 0.001 && settings.ttsFollowSpeed && ttsAudio) {
      try { ttsAudio.playbackRate = ttsLockedRate(r); } catch (_e) { /* ignore */ }
    }
  }
  // The urgent gear keeps its exact distance above the ceiling (1.55/1.4, so a
  // 1x viewer still gets precisely today's 1.55), capped in step with it.
  function ttsRateUrgentFor(cap) {
    if (settings.ttsFollowSpeed) return cap;   // locked: no faster gear
    return Math.min(2.2, cap * (TTS_RATE_URGENT / TTS_RATE_MAX));
  }
  let ttsDebtMs = 0;
  // Every line goes on air a little after its cue: the cue loop samples every
  // 120ms and the bytes still have to decode. That offset is constant, it does
  // not accumulate, and nobody hears it, but counted as debt it would put the
  // speech in permanent repayment, hurrying every line of every video to pay
  // back a lag that was never there. Only lateness past this is drift.
  const TTS_DEBT_FLOOR_MS = 300;
  // How late THIS line is against the cue it belongs to, in wall ms. Measured
  // at takeover rather than accumulated: a seek, a pause or a dropped line
  // would each need their own correction to an accumulator, and the video's
  // own clock already answers the question without any of them.
  function ttsLatenessMs(idx) {
    const v = getVideo();
    if (!v || idx == null) return 0;
    const startMs = ttsLineStartMs(idx);
    const rate = v.playbackRate || 1;
    const late = (v.currentTime * 1000 - startMs) / rate;
    return Math.max(0, late - TTS_DEBT_FLOOR_MS);
  }
  // ---- takeover trace ------------------------------------------------------
  // A ring of the last few sizing and handover decisions, readable over
  // engineStatus, so a "the line lost its last word" report from a live video
  // can be matched to what the sizing believed at that moment. Numbers and cue
  // indexes only: no line text rides along, so the diagnostic bundle carries
  // no category of data it did not already carry.
  const TTS_TRACE_MAX = 48;
  const ttsTrace = [];
  // Why the skipped lines were skipped, counted per reason for THIS video. The
  // ring above forgets, and "skipped 2" without a reason is the shape of
  // question that cost two rounds of guessing to answer: the popup can say
  // "the translation had not arrived" instead of leaving a bare number that
  // reads like a fault. Counted here rather than at each of the six skip
  // sites, so a seventh cannot be added without its reason coming along.
  let ttsSkipWhy = Object.create(null);
  function ttsTraceAdd(ev) {
    ev.t = Date.now();
    if (ev.k === "skip" && ev.why) {
      ttsSkipWhy[ev.why] = (ttsSkipWhy[ev.why] || 0) + 1;
    }
    ttsTrace.push(ev);
    if (ttsTrace.length > TTS_TRACE_MAX) ttsTrace.shift();
  }
  // ---- steady cruise -------------------------------------------------------
  // Per-line sizing in a dense stretch was the audible wobble: speech jumping
  // 1.0↔1.4 line to line, the video snapping back at every seam. After two
  // consecutive tight sizings the pair LOCKS: speech at least ttsCruiseRate,
  // video at ttsCruiseVideo of the USER'S rate, and holds until three roomy
  // sizings in a row. The hysteresis is the point. While cruising EVERY line
  // ships a fit: a fitless duck snaps the video back (inject shareRate), and
  // a set module ttsFit also parks the user-rate sampler for the stretch:
  // without that, cueTick would read our own 0.85 back as the user's choice.
  let ttsCruiseTight = 0, ttsCruiseLoose = 0, ttsCruising = false;
  // Votes on the STRUCTURAL need: what the line would have needed inside its
  // own cue, with no borrowing. The need that repayment produces is smaller by
  // construction, and voting on that would unlock cruise exactly where the
  // passage is tightest.
  function ttsCruiseNote(needRate) {
    if (!settings.ttsCruise) { ttsCruising = false; return; }
    const was = ttsCruising;
    if (needRate >= 1.05) {
      ttsCruiseLoose = 0;
      if (++ttsCruiseTight >= 2) ttsCruising = true;
    } else if (needRate <= 0.8) {
      ttsCruiseTight = 0;
      // Owing means the roomy line in hand is being spent on the last one's
      // overrun. Letting the video back up here is what turns borrowing into
      // a runaway: the repayment it was about to make is cancelled.
      if (++ttsCruiseLoose >= 3 && ttsDebtMs <= TTS_DEBT_HOLD_MS)
        ttsCruising = false;
    }
    if (ttsCruising !== was) ttsTraceAdd({ k: "cru", on: ttsCruising });
    // in between: keep the state and both counters, flapping here would just
    // move the square wave one level up
  }
  // `cap` is the ceiling IN FORCE for this line (comfortable or urgent).
  // Before it existed this clamp hard-coded 1.4, which made the urgent gear
  // dead code: the debt clamp below the cap assignment pulled every 1.55 back
  // to 1.4 while the fallback fit had been computed FOR 1.55, so the most
  // urgent lines got a video that slowed less AND speech that never sped up.
  // Present since the gear was built; found by the 2026-09-01 four-way QA.
  function ttsCruiseSpeech(rate, cap, base) {
    const top = cap || TTS_RATE_MAX;
    // A slowed picture scales the cruise floor down with it (base < 1 only
    // when ttsFollowSpeed is on and the viewer chose a rate under 1x), so a
    // dense stretch at 0.75x is not read at an absolute 1.25x.
    const k = base && base < 1 ? base : 1;
    const r = Math.max(k, Math.min(top, (Number(settings.ttsCruiseRate) || 1.25) * k));
    return Math.min(top, Math.max(rate || k, r));
  }
  function ttsCruiseFit(fit, vRate) {
    const f = Math.max(0.5, Math.min(1, Number(settings.ttsCruiseVideo) || 0.85));
    const cAbs = vRate * f;
    return fit != null ? Math.min(fit, cAbs) : cAbs;
  }
  let ttsSkipped = 0;           // lines skipped on this video: a line whose
                                // translation wasn't ready, or whose synthesis
                                // failed; nav resets both

  // Is line j inside the window anchored at `from`? Both bounds, one place:
  // the fill uses it to decide what to ask for, the reply uses it to refuse an
  // answer the window has moved past, and the prune uses it to let go. Three
  // copies of this rule drifting apart is how a line gets fetched, refused on
  // arrival, and fetched again.
  function ttsWithinAhead(j, from) {
    if (!cueList || j <= from || j >= cueList.length) return false;
    if (j > from + TTS_AHEAD_CUES) return false;
    const a = cueList[from] && cueList[from].start;
    const b = cueList[j] && cueList[j].start;
    if (a == null || b == null) return true;   // no timing: the count decides
    return b - a <= TTS_AHEAD_MS;
  }

  function ttsAheadDrop(idx) {
    const held = ttsAhead.get(idx);
    if (!held) return;
    ttsAhead.delete(idx);
    ttsAheadBytes -= held.bytes;
    try { URL.revokeObjectURL(held.url); } catch (_e) { /* ignore */ }
  }

  function ttsAheadClear() {
    for (const idx of Array.from(ttsAhead.keys())) ttsAheadDrop(idx);
    ttsAheadAsking.clear();
    ttsAheadBytes = 0;
  }

  // Hand a held line to the caller, which becomes responsible for its url.
  // The text has to match: the translation this cue will SHOW may have been
  // replaced since it was fetched, and speaking the older one is worse than
  // paying for the newer one.
  function ttsAheadTake(idx, text) {
    const held = ttsAhead.get(idx);
    if (!held || held.text !== text) return null;
    ttsAhead.delete(idx);
    ttsAheadBytes -= held.bytes;
    return held;
  }

  function ttsAheadEvict() {
    while (ttsAhead.size > TTS_AHEAD_MAX || ttsAheadBytes > TTS_AHEAD_BYTES) {
      // Drop the furthest away first: it has the most time to be asked for
      // again, and is the likeliest never to be reached at all.
      let far = -1;
      for (const k of ttsAhead.keys()) if (k > far) far = k;
      if (far < 0) return;
      ttsAheadDrop(far);
    }
  }

  function ttsStop(navigated) {
    ttsEpoch++;
    ttsSpokenIdx = -1;
    ttsPausedWith = false;         // resampled on the next tick; never carried across videos
    if (ttsHoldTimer) { clearTimeout(ttsHoldTimer); ttsHoldTimer = 0; }
    if (ttsAudio) { try { ttsAudio.pause(); } catch (_e) { /* ignore */ } ttsAudio = null; }
    if (ttsBlobUrl) { try { URL.revokeObjectURL(ttsBlobUrl); } catch (_e) { /* ignore */ } ttsBlobUrl = ""; }
    if (localTimer) { clearTimeout(localTimer); localTimer = 0; }
    if (localDeferTimer) { clearTimeout(localDeferTimer); localDeferTimer = 0; }
    localStartedAt = 0;
    if (localUtter) {
      localUtter = null;
      // cancel() leaves a paused engine paused (the flag is the engine's, not
      // the line's): resume too, or every later line is queued into silence.
      try { if (window.speechSynthesis) { window.speechSynthesis.cancel(); window.speechSynthesis.resume(); } }
      catch (_e) { /* ignore */ }
    }
    ttsFit = undefined;             // it described the line that just stopped
    ttsAsked = 0;                   // …and so did the rate it asked for
    ttsAheadClear();
    ttsAheadOff = ttsLocalFallback;  // the provider may be a different one now
    ttsSpokenText = "";
    ttsTickVid = -1;                 // a fresh start is not a jump
    ttsCruiseTight = 0; ttsCruiseLoose = 0; ttsCruising = false;
    ttsDebtMs = 0;                   // nothing is owed for a line nobody heard
    for (const rel of Array.from(ttsPendingRelease.values())) rel();
    try { window.postMessage({ source: "ytds-content", type: "ttsDuck", on: false, nav: !!navigated }, location.origin); }
    catch (_e) { /* ignore */ }
  }

  // Stop the line the viewer seeked away from, and ONLY that line. Not
  // ttsStop: the look-ahead window survives (a short jump forward lands
  // inside it) and the epoch stays (in-flight replies are already refused by
  // the containment test). Not a bare pause either: ttsFollowPause would
  // resume it on the next tick as if nothing had happened.
  function ttsCutResidual(tMs) {
    if (ttsAudio) { try { ttsAudio.pause(); } catch (_e) { /* ignore */ } ttsAudio = null; }
    if (ttsBlobUrl) { try { URL.revokeObjectURL(ttsBlobUrl); } catch (_e) { /* ignore */ } ttsBlobUrl = ""; }
    if (localTimer) { clearTimeout(localTimer); localTimer = 0; }
    if (localDeferTimer) { clearTimeout(localDeferTimer); localDeferTimer = 0; }
    localStartedAt = 0;
    if (localUtter) {
      localUtter = null;
      // cancel() leaves a paused engine paused (the flag is the engine's, not
      // the line's): resume too, or every later line is queued into silence.
      try { if (window.speechSynthesis) { window.speechSynthesis.cancel(); window.speechSynthesis.resume(); } }
      catch (_e) { /* ignore */ }
    }
    // The debt describes how far behind the line the viewer jumped away from
    // was running. There is no such line any more, and carrying its lateness
    // into the landing point would hurry the first line after a seek for a
    // lag nobody ever heard.
    ttsDebtMs = 0;
    ttsFit = undefined;
    ttsAsked = 0;
    ttsSpokenIdx = -1;               // a seek back must be allowed to re-read it
    ttsSpokenText = "";
    // The landing spot may be about to re-duck: releasing here and re-ducking
    // one tick later is the square wave the duck-hold removed. Hold when a cue
    // is live at the landing time; the safety lets go if nobody claims it.
    if (settings.ttsEnabled && !orphaned && cueList && activeCueIdxAt(tMs) >= 0) {
      clearTimeout(ttsHoldTimer);
      ttsHoldTimer = setTimeout(() => { ttsHoldTimer = 0; ttsDuck(false); }, 700);
    } else {
      ttsDuck(false);
    }
  }

  // Duck rides ONE message with everything inject.js needs: the duck depth
  // (a setting, sent along because inject has no chrome.*) and, when a line
  // cannot fit even at 1.4× speech, `fit`: the absolute video rate at which
  // it just would. Volume and rate then restore at the same three points:
  // line end, next line's takeover, ttsStop.
  function ttsFollowPause(paused) {
    if (paused === ttsPausedWith) return;
    ttsPausedWith = paused;
    try {
      if (paused) {
        if (ttsAudio && !ttsAudio.paused && !ttsAudio.ended) ttsAudio.pause();
        // The local path cannot be resumed mid-word reliably, but it can be
        // held: Chrome's pause/resume on speechSynthesis is exactly this case.
        // Its watchdog has to stop counting too, or a long pause fires it and
        // the video gets its sound back with a voice still queued to speak.
        if (localUtter) {
          if (localTimer) { clearTimeout(localTimer); localTimer = 0; }
          try { window.speechSynthesis && window.speechSynthesis.pause(); }
          catch (_e) { /* ignore */ }
        }
      } else {
        if (ttsAudio && ttsAudio.paused && !ttsAudio.ended) {
          const p = ttsAudio.play();
          if (p && p.catch) p.catch(() => { /* the next cue takes over */ });
        }
        // Unconditionally, and this is the whole point: the paused flag lives
        // on speechSynthesis itself, not on the utterance, and cancel() does
        // not clear it. Pause while a line is speaking, then let that line go
        // away: a video change, a provider change, read-aloud switched off:
        // and there is nothing left holding a reference to resume through. The
        // engine stays paused, every later line is queued into it and says
        // nothing, and pressing play does not help. Pause once and read-aloud
        // is over for the rest of the video.
        try { window.speechSynthesis && window.speechSynthesis.resume(); }
        catch (_e) { /* no engine here: nothing to resume */ }
        if (localUtter) {
          // Re-armed at the ceiling rather than the estimate: how much of the
          // line is left to say is not knowable here, and releasing the duck
          // late is the error this path is written to prefer.
          clearTimeout(localTimer);
          localTimer = setTimeout(() => {
            if (!localUtter) return;
            localUtter = null;
            ttsDuck(false);
          }, TTS_LOCAL_MAX_MS);
        }
      }
    } catch (_e) { /* a paused voice is not worth an exception */ }
  }

  // A line's end is not the passage's end. Releasing the duck between two
  // lines that nearly touch made dense passages a 25%↔100% square wave, and
  // the release, carrying no fit, snapped the video back to full speed for
  // the seam. When the next line starts within this window, keep the duck
  // (and the fit it carries); the next takeover re-ducks with its own
  // numbers. The safety timer is for the seam that never gets its next line
  // (translation missing, line skipped): held quiet with nobody speaking is
  // the "original audio stuck low" bug, so an unclaimed hold lets go.
  const TTS_DUCK_HOLD_MS = 1400;
  let ttsHoldTimer = 0;
  function ttsDuckOffOrHold(idx) {
    // A zero-duck never crosses a line boundary as zero: a gap at 0 is
    // silence, and a failed next line would park it there. But restoring all
    // the way UP and re-muting 300ms later was worse: the round trip's
    // give-back ramp raced the next duck and poisoned the saved volume (the
    // 80→20→15→5→0 walk-down, fixed in inject too), and the full-volume blip
    // between deep lines was its own noise. So the mute is DEMOTED to the
    // stored duck level first; the ordinary hold/off logic below then treats
    // it like any speaking-level duck.
    if (ttsDuckZero) ttsDuck(true);
    if (settings.ttsEnabled && !orphaned && idx != null && cueList) {
      const v = getVideo();
      const nx = ttsWindowEnd(idx);
      if (v && !v.paused && !isAdShowing() && nx && nx.start != null) {
        // The gap is on the video's clock; the hold is a wall-clock timer.
        // At 0.75x a 1s gap lasts 1.33s, and the hold let go before the line.
        const gap = (nx.start - v.currentTime * 1000) / (v.playbackRate || 1);
        if (gap > -500 && gap < TTS_DUCK_HOLD_MS) {
          clearTimeout(ttsHoldTimer);
          ttsHoldTimer = setTimeout(() => { ttsHoldTimer = 0; ttsDuck(false); },
            Math.max(0, gap) + 600);
          return;
        }
      }
    }
    ttsDuck(false);
  }

  function ttsDuck(on, fit) {
    if (on && ttsHoldTimer) { clearTimeout(ttsHoldTimer); ttsHoldTimer = 0; }
    // Releasing the duck releases the rate with it. Nothing used to clear
    // ttsFit when a line simply ENDED (only a stop or a seek did) so between
    // one line and the next it still held the last line's value, and the
    // sampler below, which only looks while no fit of ours is applied, was
    // shut for the whole gap. On a stretch with no subtitles it stayed shut.
    if (!on) ttsFit = undefined;
    // What we are asking for, written down before the message leaves. inject
    // will confirm it, but its reply can arrive AFTER the element's own
    // ratechange, and a ratechange with no ask on record reads as the viewer
    // reaching for the dial.
    ttsAsked = (on && typeof fit === "number" && fit > 0) ? fit : 0;
    // Deep sink fades the original by the ABSOLUTE rate, with the knob as the
    // ceiling. The first cut of this compared fit to 70% of the viewer's OWN
    // rate: at 2x that muted original playing at 1.0-1.4x absolute, which is
    // perfectly intelligible, and the owner's knob at 100% counted for
    // nothing ("原声直接静音", 2026-09-01). Garble is a property of the
    // absolute playback rate: above 0.7x the original is speech and gets the
    // full knob; below 0.5x it is garble at any volume and goes to zero even
    // over a loud knob; between them it fades linearly. Only completeness
    // mode can sink below 0.7x absolute at normal viewing rates, so the knob
    // keeps its plain meaning everywhere else. inject's 200ms volume ramp
    // turns each step into a fade. (四方合成:sub 的绝对阈值诊断 + 三方的
    // 「旋钮是天花板」共识;端点 0.5/0.7 = garble 区上沿 / 原 1x deep 阈值。)
    let pct = settings.ttsDuckPct;
    if (on && settings.ttsComplete && typeof fit === "number" && fit > 0) {
      const audible = Math.max(0, Math.min(1, (fit - 0.5) / 0.2));
      pct = Math.round(settings.ttsDuckPct * audible);
    }
    ttsDuckZero = !!(on && pct === 0 && typeof fit === "number");
    try { window.postMessage({ source: "ytds-content", type: "ttsDuck", on: !!on,
      pct: pct, fit: fit }, location.origin); }
    catch (_e) { /* ignore */ }
  }

  // What the user is reading right now: the only text worth speaking. "…" is
  // the in-flight placeholder, and same-language videos have nothing to speak.
  // null = nothing to speak, ever (not a skip); "" = not ready (a skip).
  // A line that is nothing but a bracketed stage note，（笑声）/(Applause)/
  // [Music], or a ♪ lyric marker has no voice to give it: null, not a skip.
  const TTS_STAGE_NOTE = /^[（(\[【〔♪♫♬].*[）)\]】〕♪♫♬]$/;
  // The line ANY cue would speak, not just the one on screen, and not read
  // off the screen. It answers the same question renderTranslationForCue
  // answers, in the same order, minus the painting and minus asking for
  // anything that is missing.
  //
  // Reading transEl.textContent was three problems in one line. It could only
  // ever describe the active cue, so the look-ahead had to get its text from
  // cue.trans instead, which exists only on a track YouTube translated cue
  // for cue, so on every other track the look-ahead gave up on its first line
  // and each sentence paid a full round trip while its cue was already up. The
  // two sources also disagree legally (dedupeTrans, sameLangLine), and
  // ttsOnCue compares them to decide whether a prefetched line is the line it
  // wanted: a mismatch quietly threw the audio away and fetched it again. And
  // while a fresh translation is in flight the previous one is still on screen,
  // so the speaker could read out the line before.
  //
  // Contract, unchanged: null = nothing to speak, ever (not a skip);
  // "" = no answer yet (a skip); anything else is the line.
  // Join one sentence's worth of YouTube's per-fragment translations. The
  // fragments were cut mid-sentence, so they rejoin without a seam: "从" +
  // "旁观者的角度来看" is the sentence YouTube would have given for the whole
  // thing. A space goes in only where both sides are wordy scripts: putting
  // one between two CJK characters would be a word break that is not there.
  // A space between two fragments only where both sides are written with
  // spaces (Latin, Greek, Cyrillic...), never between CJK characters, and
  // never before closing punctuation.
  const NOSPACE_CH = /[\u0e00-\u0fff\u1000-\u109f\u1780-\u17ff\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;
  // Auto-captions write a thinking sound as "mm", which every translator
  // reads as millimetres (毫米, "μμ."). Written "hmm", it translates as the
  // hesitation it is; "5 mm" (a number before it) stays a unit.
  function cleanAsrText(text) {
    let t2 = String(text || "");
    if (/^\s*m{2,}[.!?…]*\s*$/i.test(t2)) return t2.replace(/m{2,}/i, "hmm");
    return t2.replace(/(^|[^\d\s]\s+|^\s+)(m{2,})(?=$|[\s,.;:!?…])/gi, (all, pre) => pre + "hmm");
  }
  // A line that is only a hesitation: nothing to translate. The tlang track
  // still has YouTube's own reading of it ("毫米"), which is left out.
  const FILLER_RE = /^(?:h?m{2,}|hm+|uh+|um+|erm)[.,!?…]*$/i;
  function asrFiller(text) {
    return cueTrackKind === "asr" && FILLER_RE.test(String(text || "").trim());
  }
  // Every cue of the span is a hesitation: there is no sentence to show.
  function fillerSpan(span) {
    for (let k = span.startIdx; k <= span.endIdx; k++) {
      const c = cueList && cueList[k];
      if (c && c.text && !asrFiller(c.text)) return false;
    }
    return true;
  }
  function joinGap(a, b) {
    const x = a.slice(-1), y = b.charAt(0);
    if (!x || !y || /\s/.test(x) || /\s/.test(y)) return "";
    if (NOSPACE_CH.test(x) && NOSPACE_CH.test(y)) return "";
    if (/[,.;:!?)\]\u00bb\u201d\u2019]/.test(y)) return "";
    return /[\p{L}\p{N}.,;:!?)\]\u00bb\u201d\u2019"']/u.test(x) && /[\p{L}\p{N}(\[\u00ab\u201c"']/u.test(y) ? " " : "";
  }
  function tlangSpanText(span) {
    let out = "";
    for (let k = span.startIdx; k <= span.endIdx; k++) {
      const c = cueList && cueList[k];
      if (!c) continue;
      let part;
      if (cueAligned && typeof c.trans === "string" && c.trans) part = c.trans;
      else if (tcueList && cueAligned === false) {
        const m = nearestTcue(c.start);
        part = m ? m.text : "";
      }
      // A hesitation ("mm") that YouTube translated as millimetres.
      if (asrFiller(c.text)) continue;
      part = dedupeTrans(part || "", c.text);
      if (!part) continue;
      // A fragment repeated verbatim by the scrolling track says nothing new.
      if (out.endsWith(part)) continue;
      if (!out) { out = part; continue; }
      out += joinGap(out, part) + part;
    }
    return out;
  }

  function cueSpeechText(idx) {
    const cue = cueList && cueList[idx];
    if (!cue) return "";
    if (ttsReadsOriginal()) {
      const o = String(cue.text || "").replace(/\s*\n\s*/g, " ").trim();
      if (!o || TTS_STAGE_NOTE.test(o) || o.charAt(0) === "♪") return null;
      // Third language: the line in the reader's own language is a translation
      // of this one; speak it when it is ready, never the source in its voice.
      // Not translated yet is "" (a skip, counted), not null: null means
      // "nothing to say, ever", and the line was vanishing from the counts.
      if (thirdLangMode()) return nativeCache.get(nativeKey(cue.text)) || "";
      return o;
    }
    if (cueSameLang) return null;
    const origText = cue.text;
    let text;
    // Under tlang on a scrolling track the voice speaks whole sentences, not
    // the fragments the captions are drawn in: the first cue of a sentence
    // says all of it, and the fragments it swallowed say nothing at all:
    // null, which this contract already defines as "never to be spoken", so
    // they are not charged as skips either.
    if (cueToSpan && speechSpans && cueToSpan[idx] != null) {
      const span = speechSpans[cueToSpan[idx]];
      if (span) {
        if (idx !== span.startIdx) return null;
        text = tlangSpanText(span);
      }
    }
    // A stranded mark is the same case as a swallowed fragment: the sentence
    // went out with the cue before, and this one has nothing left to say. It
    // reaches here only on a MANUAL track, where there are no spans to swallow
    // it: a cloud voice was being sent "。" to pronounce, which spends a
    // request to say nothing AND cuts off the sentence still being spoken.
    if (text === undefined && cueAligned && isStrandedMark(cue.trans, origText)) return null;
    if (text === undefined && cueAligned && typeof cue.trans === "string" && cue.trans) {
      text = dedupeTrans(cue.trans, origText);
    } else if (text === undefined && tcueList && cueAligned === false) {
      const m = nearestTcue(cue.start);
      if (m && isStrandedMark(m.text, origText)) return null;
      if (m) text = dedupeTrans(m.text, origText);
    }
    if (text === undefined) {
      const perCue = transCache.get(cueVideoId + " " + idx);
      if (perCue !== undefined) {
        text = dedupeTrans(perCue, origText);
      } else {
        // The sentence group this cue belongs to: cueToGroup, not
        // activeGroupIdx: the group of the cue being asked about, which for a
        // look-ahead is not the group on screen.
        const g = (cueToGroup && cueToGroup[idx] != null) ? cueToGroup[idx] : -1;
        if (g >= 0) {
          const gCached = transCache.get(groupKey(g));
          // "" is the group-echo marker: the sentence already speaks the
          // target language. What goes on the translation line in that case is
          // sameLangLine: empty when the original line is showing, the
          // ORIGINAL TEXT when the user has hidden it, so the video still has
          // subtitles. Speech has to follow the same rule or it contradicts
          // the screen: with the original line hidden, the overlay shows a
          // line and read-aloud said nothing, and did not even count it.
          if (gCached !== undefined) {
            text = gCached === "" ? sameLangLine(origText) : gCached;
          }
        }
      }
    }
    if (text === undefined) return "";            // not translated yet
    const out = String(text).trim();
    if (!out) return null;                        // nothing to say, not a skip
    if (TTS_STAGE_NOTE.test(out) || out.charAt(0) === "♪") return null;
    return out;
  }

  // (The guard that used to be documented here: "is the line this audio was
  // made for still the line on screen": lived one rewrite and is gone: it
  // compared source sentences, and on per-cue aligned answers that let a
  // stale slice take the speaker from the one actually talking. The story,
  // and the claim-based guard that replaced it, are with ttsClaimStillCurrent
  // below.)

  // A line whose translation was not ready when its cue began is skipped, and
  // that is the right call: spoken two seconds late it would talk over the one
  // after it. What was wrong is that nothing ever came back for it. cueTick
  // does not re-enter a cue it is already on, and the reply that fills the
  // cache paints the screen without telling read-aloud, so on a long sentence
  // the words sat there, unspoken, for their whole seven seconds with room to
  // spare, and the status line said nothing was wrong.
  //
  // Offer the line once, at the moment its words exist, and only while it is
  // still the line on screen with nothing claimed for it. The claim ttsOnCue
  // writes is what stops this from firing twice; ttsFitFor is what decides
  // whether what is left is enough to say it in.
  function ttsCatchUp(gIdx) {
    if (!settings.ttsEnabled || orphaned) return;
    if (activeCueIdx < 0 || !cueList || !cueToGroup) return;
    if (cueToGroup[activeCueIdx] !== gIdx) return;
    // Paused means stop: the pause follower only acts when the state FLIPS,
    // so audio started after the pause would have nobody to stop it: it spoke
    // over a frozen frame (measured in the rig). The line is forfeited, same
    // as if its translation had never come. Adverts likewise: cueTick clears
    // the overlay on its next turn, but this callback can land inside the
    // 120ms before it does.
    const v = getVideo();
    if (!v || v.paused || isAdShowing()) return;
    // Survives mutation, deliberately kept: ttsOnCue's own guards (same index,
    // then same text in the same group) already stop a second CLAIM from
    // becoming a second voice, so removing this line does not turn any
    // assertion red. What it does turn is a claim that is taken and then
    // handed straight back: ttsAheadTake pulls the prefetched line out of the
    // window and the dedupe branch revokes it: for every late reply on a
    // sentence that is already speaking. Cheap to keep, and the thing it
    // guards is one refactor of ttsOnCue away from being a real double-read.
    if (ttsSpokenIdx >= 0 && cueToGroup[ttsSpokenIdx] === gIdx) return;
    const cue = cueList[activeCueIdx];
    if (!cue) return;
    // From the LINE's start, not the slice's: a group-text sentence caught up
    // on its second slice is already a slice deep, and "just arrived" here
    // meant the whole sentence played from the top over its own second half.
    const into = Math.max(0, v.currentTime * 1000 - ttsLineStartMs(activeCueIdx));
    ttsOnCue(activeCueIdx, cue, into);
  }

  // Whether the request claimed under cue `idx` still owns the speaker. The
  // speaker belongs to the CLAIM (ttsSpokenIdx, written before the round
  // trip), never to the source sentence.
  //
  // The original guard was `idx === activeCueIdx`, and it dropped whole
  // sentences: the claim sits on the FIRST slice, the rest of the group
  // dedupes against it, and synthesis outlasts one slice. The first rewrite
  // compared "same source sentence" instead, and introduced the opposite
  // failure on own-key aligned answers, where every slice speaks ITS OWN line
  // and claims in turn: a slow reply for slice one took the speaker over
  // while slice two was already talking: stale words, and on the local
  // engine a cancel() of the line actually being said. The review that
  // caught it was right: the sentence is not who owns the speaker.
  //
  // So, the claim test. Group-text mode: the dedupe keeps ttsSpokenIdx on the
  // first slice all sentence long, so the slow reply still lands: the
  // original fix survives. Per-cue mode: the next slice's claim moves
  // ttsSpokenIdx and the stale reply is refused. The containment test bounds
  // the rest: a reply whose line the playhead has left entirely (a seek, or
  // past the window into the next line's time) is dropped, not spoken over
  // whatever is there now. Everything else still goes through ttsStop and the
  // epoch: new video, advert, read-aloud off, target-language change.
  function ttsClaimStillCurrent(idx) {
    if (idx !== ttsSpokenIdx) return false;      // superseded by a later claim
    if (idx === activeCueIdx) return true;       // plainly on screen
    const v = getVideo();
    if (!v) return false;
    const now = v.currentTime * 1000;
    const nx = ttsWindowEnd(idx);
    return now >= ttsLineStartMs(idx) && (nx == null || nx.start == null || now < nx.start);
  }

  // The claim's containment test at an EXPLICIT time. The jump judge runs
  // before the tick moves activeCueIdx, so ttsClaimStillCurrent's shortcut
  // would answer for where the viewer WAS, not where they landed.
  function ttsSpokenContains(tMs) {
    if (ttsSpokenIdx < 0) return false;
    const nx = ttsWindowEnd(ttsSpokenIdx);
    return tMs >= ttsLineStartMs(ttsSpokenIdx) &&
      (nx == null || nx.start == null || tMs < nx.start);
  }

  // A jump that lands INSIDE the sentence being spoken: keep speaking, but
  // line the cloud audio up with the new spot: what is left to say should
  // take as long as what is left to watch, the same account ttsPlay settles
  // for a seek that lands mid-line. The local engine has no seek; it keeps
  // its old offset, as before.
  function ttsRealign(tMs) {
    const a = ttsAudio;
    if (!a || a.paused || a.ended) return;
    const vv = getVideo();
    const vRateNow = (vv && vv.playbackRate) || 1;
    const nx = ttsWindowEnd(ttsSpokenIdx);
    const cue = cueList && cueList[ttsSpokenIdx];
    const winEnd = nx && nx.start != null ? nx.start
      : (cue && cue.end != null ? cue.end : 0);
    if (!winEnd) return;
    // What is left to WATCH is video time; the audio runs on the wall clock.
    const leftS = Math.max(0, (winEnd - tMs) / 1000) / vRateNow;
    const dur = a.duration || 0;
    if (!isFinite(dur) || dur <= 0.3) return;
    const target = Math.max(0, Math.min(dur - 0.05, dur - leftS * (a.playbackRate || 1)));
    // Only for a real displacement: nudging every wobble is its own stutter.
    if (Math.abs(target - a.currentTime) > 0.35) {
      try { a.currentTime = target; } catch (_e) { /* not seekable: play on */ }
    }
  }

  function ttsOnTimeJump(tMs) {
    if (ttsSpokenIdx < 0) return;
    if (ttsSpokenContains(tMs)) { ttsRealign(tMs); return; }
    ttsJumpCuts++;
    ttsTraceAdd({ k: "cut", by: "jump", vt: Math.round(tMs), pi: ttsSpokenIdx });
    ttsCutResidual(tMs);
  }

  // One sentence-worth of speech, or one slice-worth? Own-key aligned answers
  // fill the per-cue cache and every slice speaks its own line; the
  // group-text engines cache one string for the whole sentence and the other
  // slices dedupe away. Which granularity a cue is on decides where its line
  // STARTS (how far in are we) and where its window ENDS (who takes over).
  // The per-cue cache is the honest witness: it exists exactly when the
  // slices have lines of their own.
  function ttsPerCueInGroup(idx) {
    return transCache.has(cueVideoId + " " + idx);
  }

  function ttsLineStartMs(idx) {
    // A spoken sentence begins where its FIRST fragment does, not where the
    // fragment that happens to be on screen does.
    if (cueToSpan && speechSpans && cueToSpan[idx] != null) {
      const sp = speechSpans[cueToSpan[idx]];
      const c0 = sp && cueList && cueList[sp.startIdx];
      if (c0 && c0.start != null) return c0.start;
    }
    if (cueToGroup && sentGroups && cueToGroup[idx] != null && !ttsPerCueInGroup(idx)) {
      const grp = sentGroups[cueToGroup[idx]];
      if (grp && grp.start != null) return grp.start;
    }
    const c = cueList && cueList[idx];
    return (c && c.start) || 0;
  }

  // Where this LINE's window ends: the cue that will actually take over from
  // it, which in group mode is the first cue of the NEXT SENTENCE, not the
  // next slice of this one. Both callers used cueList[idx + 1] and so measured
  // a sentence against a third of the time it owns: a 1.2s utterance in a 1.5s
  // sentence was told it had 0.4s, pinned to 1.4x and handed inject a fit of
  // 0.47 (clamped to 0.76): the video slowed, audibly, on every multi-cue
  // sentence, for nothing. Measured in the rig; the number above is the one it
  // printed. The slice boundary was never a deadline: the rest of the group
  // dedupes away and nothing takes over there.
  // …but only where the sentence really IS the line. On per-cue answers the
  // next slice claims and takes over, so the slice is the window. And a last
  // sentence with nothing after it ends at its own end: the old fallback
  // was the claimed CUE's end, one slice again, which brought the squeeze
  // this function removes back on every video's final line.
  function ttsWindowEnd(idx) {
    // …and it owns the room up to the NEXT sentence, not up to the next
    // fragment of itself. Sized against a fragment, a whole spoken sentence
    // reads as needing three times the speed it really does.
    if (cueToSpan && speechSpans && cueToSpan[idx] != null) {
      const sp = speechSpans[cueToSpan[idx]];
      if (sp && sp.endIdx != null) {
        const after = cueList && cueList[sp.endIdx + 1];
        const own = cueList && cueList[sp.endIdx];
        if (after || own) return after || { start: own.end };
      }
    }
    if (cueToGroup && sentGroups && cueToGroup[idx] != null && !ttsPerCueInGroup(idx)) {
      const grp = sentGroups[cueToGroup[idx]];
      if (grp && grp.endIdx != null) {
        return (cueList && cueList[grp.endIdx + 1]) || { start: grp.end };
      }
    }
    return (cueList && cueList[idx + 1]) || null;
  }

  function ttsDecode(b64, mime) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: mime || "audio/mpeg" }));
    return { url, audio: new Audio(url) };
  }

  // Fit the line into what is LEFT of its cue at the moment it can start:
  // the full cue length would understate the squeeze once any latency has
  // spent part of it. Mild speech speed-up first (past 1.4× turns into
  // chipmunk); when even 1.4× cannot fit, return the absolute video rate at
  // which it just would, and inject.js slows toward it (never below 76% of
  // the user's own rate). Still not enough? The line runs long and the next
  // line's start wins.
  function ttsFitFor(audio, cue, next) {
    // Infinity is what some streamed blobs report until they have played.
    const durMs = isFinite(audio.duration) ? audio.duration * 1000 : 0;
    const v = getVideo();
    // The USER'S rate, not the live one: the live one may be our own
    // slowdown, and sizing against it declares the next line "fits unaided",
    // whose no-fit duck then snaps the video back up (see ttsUserBase).
    const vRate = ttsUserBase || ((v && v.playbackRate) || 1);
    // The line's real window runs to the NEXT line's start, not to its own
    // cue end: the gap between cues is free speaking time (the competitor's
    // continuous track eats it too), and an overlapping next cue takes over
    // at ITS start, making the window honestly shorter.
    const endMs = next && next.start != null ? next.start
      : (cue && cue.end != null ? cue.end : 0);
    const ownMs = Math.max(300, v && endMs
      ? endMs - v.currentTime * 1000
      : (cue && cue.dur) || 0);
    // The line's OWN cue is the window, and cruise votes on the need it
    // produces: a vote no borrowing can deflate.
    const ownNeed = (durMs * vRate) / ownMs;
    ttsCruiseNote(ownNeed);                           // structural need
    let leftMs = ownMs, needRate = ownNeed;
    // Borrowing is the LAST tier, not a default. Speech speed handles the
    // gentle squeeze and the video slowdown handles the hard one, and neither
    // of them falls behind, so a line that either tier can still absorb is
    // sized against its own cue and finishes inside it, owing nothing.
    // Reaching for the budget any earlier would relax every line in the video
    // by a second and leave the speech permanently late, which is "always
    // behind", not "catching up". Only a line past what both tiers together
    // can hold reaches beyond its cue end, and only as far as the budget
    // still allows. Video ms against video ms: the budget is wall clock, so
    // it is scaled by the rate in force before joining a window read off the
    // video's own clock.
    let fit, borrowed = 0;
    const rateCap = ttsRateMaxFor(vRate);
    if (ownNeed > rateCap / TTS_VIDEO_FLOOR) {
      // Spend the free tier first. The picture goes to its floor, which buys
      // real speaking time and costs no drift, and only what is STILL missing
      // after that is borrowed. Skipping the slowdown here and borrowing the
      // whole shortfall would owe far more than the line actually needed.
      // With "read everything" on, the floor is the line's own need: the
      // picture sinks exactly as deep as speech at the ceiling requires, and
      // no deeper: hard-floored at a quarter of the user's rate so one
      // pathological line cannot park the video (debt absorbs past that).
      // Measured 2026-08-31: at 2x the fixed floor cuts the tail of nearly
      // every dense line (need median 3.2 vs 1.84 absorbed); this is the one
      // mechanism that buys completeness at any speed, chosen over a deeper
      // fixed floor (2.58 still loses to the median) by both outside reviews.
      fit = settings.ttsComplete
        ? Math.max(vRate * TTS_COMPLETE_FLOOR,
            Math.min((rateCap * ownMs) / durMs, vRate * TTS_VIDEO_FLOOR))
        : vRate * TTS_VIDEO_FLOOR;
      // What the cue is worth in wall time once the picture is at that floor,
      // against what the line needs at the comfortable ceiling.
      const wallHave = ownMs / fit;
      const wallWant = durMs / rateCap;
      borrowed = Math.min(Math.max(0, wallWant - wallHave),
        Math.max(0, TTS_DEBT_MAX_MS - ttsDebtMs));
      leftMs = (wallHave + borrowed) * fit;         // back to video ms
      needRate = durMs / (wallHave + borrowed);
    }
    // Past 60% of the cap a line that still will not fit gets one gear beyond
    // the comfortable ceiling, rather than losing its end.
    const cap = (ttsDebtMs > TTS_DEBT_MAX_MS * 0.6 && needRate > rateCap)
      ? ttsRateUrgentFor(rateCap) : rateCap;
    const base = ttsBaseRateFor(vRate, cap);
    audio.playbackRate = base;
    if (needRate > base) {
      audio.playbackRate = Math.min(cap, needRate);
      if (needRate > cap && fit == null) fit = (cap * leftMs) / durMs;
    }
    if (ttsCruising) {
      audio.playbackRate = ttsCruiseSpeech(audio.playbackRate, cap, base);
      fit = ttsCruiseFit(fit, vRate);
    }
    // Repayment is made out of speech, never out of the video: slowing the
    // picture to catch up would make the lag both longer AND more visible.
    // While anything is owed the speech holds at the cruise floor: clamped to
    // the cap IN FORCE, never back down through it (the dead-gear bug).
    if (ttsDebtMs > TTS_DEBT_CLEAR_MS)
      audio.playbackRate = ttsCruiseSpeech(audio.playbackRate, cap, base);
    // Locked to the video: whatever the tiers above decided, the voice speaks
    // at the viewer's rate. (They already clamp to it; this is the guarantee.)
    if (settings.ttsFollowSpeed) audio.playbackRate = base;
    // Time-stretch, not tape speed: a slowed voice keeps its pitch. And the
    // default rides along, so nothing that reloads the element resets it.
    try { audio.preservesPitch = true; } catch (_e) { /* ignore */ }
    try { audio.defaultPlaybackRate = audio.playbackRate; } catch (_e) { /* ignore */ }
    ttsTraceAdd({ k: "fit", vt: v ? Math.round(v.currentTime * 1000) : -1,
      dur: Math.round(durMs), left: Math.round(leftMs), own: Math.round(ownMs),
      debt: Math.round(ttsDebtMs), bor: Math.round(borrowed),
      need: Math.round(needRate * 100) / 100,
      rate: Math.round((audio.playbackRate || 1) * 100) / 100,
      fit: fit == null ? -1 : Math.round(fit * 100) / 100,
      cru: ttsCruising });
    return fit;
  }

  // Fetch one line of the window ahead, decoded to a ready Audio, so its cue
  // starts with no round trip. Synthesis latency is what eats the cue window
  // and got lines cut mid-word (measured live; the competitor avoids it by
  // pre-synthesizing the whole track).
  //
  // This header used to describe a single "next line" slot that could only be
  // filled on whole-track cues, because it read the text off cue.trans.
  // Neither is still true: cueSpeechText answers for any cue on any engine,
  // and there are several lines in the air rather than one.
  function ttsAheadAsk(j, text) {
    const nEpoch = ttsEpoch;
    const token = ++ttsAskSeq;
    ttsAheadAsking.set(j, { token: token, text: text });
    extCall(() => chrome.runtime.sendMessage(
      // Not urgent: a line fetched ahead has a next time round, its cue will
      // ask again when it arrives. That is the contract the worker's shedding
      // was written to, and it is what keeps a rate limit from being made
      // worse by the look-ahead.
      { type: "ttsSpeak", text, targetLang: ttsLang(), urgent: false },
      (resp) => {
        // Freeing the slot comes first and happens on every path. A service
        // worker Chrome killed answers by setting lastError and nothing else;
        // a slot left marked in-flight is never retried and never given back,
        // so two of those and the look-ahead is finished for the rest of the
        // video, in silence.
        const mine = ttsAheadAsking.get(j);
        if (mine && mine.token === token) ttsAheadAsking.delete(j);
        if (chrome.runtime.lastError) return;
        if (resp && resp.ok && resp.local) {
          // Keyless local speech: nothing to hold, and asking again for every
          // cue is two wasted round trips per line for the DEFAULT provider.
          ttsAheadOff = true;
          ttsAheadClear();
          return;
        }
        if (nEpoch !== ttsEpoch || !resp || !resp.ok || !resp.b64) return;
        if (ttsAhead.has(j)) return;       // a newer answer already landed
        // …and refuse an answer for a cue the window has already moved past.
        // Storing it decoded a blob that nothing would use and that only the
        // NEXT fill would free, and if the playhead is between cues at that
        // moment there is no next fill, so it was held until one came.
        if (activeCueIdx >= 0 && !ttsWithinAhead(j, activeCueIdx)) return;
        try {
          const d = ttsDecode(resp.b64, resp.mime);
          // base64 length, not decoded bytes: a third too big, and it is a cap
          // rather than a measurement. Counting the real length would mean
          // decoding twice.
          ttsAhead.set(j, { text, audio: d.audio, url: d.url, bytes: resp.b64.length });
          ttsAheadBytes += resp.b64.length;
          ttsAheadEvict();
          // If the eviction just threw away what we inserted: it drops the
          // furthest-away entry, and the one that arrived last usually IS the
          // furthest, then topping up below would ask for it again, get it
          // again, and evict it again. The byte cap makes that reachable:
          // unlike the count cap it stops as soon as the total fits, which can
          // leave the map strictly below both caps and the fill willing to
          // refill. Six long WAV lines from Qwen is enough.
          if (!ttsAhead.has(j)) return;
          // Top the window up now that a slot is free, rather than waiting for
          // the next cue. Sitting on one long line would otherwise leave the
          // window at whatever depth a single pass could reach.
          //
          // Only on success, and that is not tidiness: a failed index is not
          // in the map, so a fill triggered by a failure would immediately ask
          // for the same index again, and again. Failures wait for the next
          // cue change, which is also the retry pacing.
          if (nEpoch === ttsEpoch && settings.ttsEnabled && activeCueIdx >= 0) {
            ttsFillAhead(activeCueIdx);
          }
        } catch (_e) { /* best-effort */ }
      }));
  }

  // Slide the window to sit just after `idx` and fill whatever it can.
  function ttsFillAhead(idx) {
    for (const k of Array.from(ttsAhead.keys())) {
      if (!ttsWithinAhead(k, idx)) ttsAheadDrop(k);
    }
    for (const k of Array.from(ttsAheadAsking.keys())) {
      // Not cancellable. The reply is refused on arrival (see ttsAheadAsk):
      // it used to be decoded, given a blob and stored, and only pruned by
      // the NEXT fill. Either way the slot has to stop counting against a
      // window it is no longer inside.
      if (!ttsWithinAhead(k, idx)) ttsAheadAsking.delete(k);
    }
    if (ttsAheadOff || ttsLocalFallback) return;
    // What the window is already holding or waiting for. A sentence group gives
    // every one of its cues the same translation, so without this the six slots
    // fill with copies of one sentence and the entry evicted for being furthest
    // away is the genuinely next one.
    const held = new Set();
    for (const v of ttsAhead.values()) held.add(v.text);
    // Including what is on the way. The check below skips an in-flight index
    // BEFORE its words can count as held, so without this the next cue of the
    // same sentence group looks unfetched and is bought again: the same audio
    // paid for twice, and the copy then claimed by a cue that turns out to have
    // nothing to say. Argued, not measured: producing it needs a look-ahead
    // request for a group that is not the one on screen, and the rig's
    // translation stub only translates a group once its cue comes up, so no
    // future group ever has text for the window to fetch. Kept because it can
    // only ever prevent a request, never cause one.
    for (const v of ttsAheadAsking.values()) { if (v && v.text) held.add(v.text); }
    // The line on air counts as held: the cue after it inside the same sentence
    // group carries the very same words, so fetching it would be paying for a
    // copy of what is being said right now.
    if (ttsSpokenText) held.add(ttsSpokenText);
    for (let j = idx + 1; ttsWithinAhead(j, idx); j++) {
      if (ttsAheadAsking.size >= TTS_AHEAD_INFLIGHT) return;
      if (ttsAhead.size >= TTS_AHEAD_MAX || ttsAheadBytes >= TTS_AHEAD_BYTES) return;
      if (ttsAhead.has(j) || ttsAheadAsking.has(j)) continue;
      // "" here is "no translation yet", not "nothing to say": skip it this
      // round and let the next cue's fill pick it up once it has landed.
      const text = cueSpeechText(j);
      if (!text || held.has(text)) continue;
      held.add(text);
      ttsAheadAsk(j, text);
    }
  }

  // Put ONE decoded line on air: wait out the grace window, take over from
  // the sounding line, size the fit at the true start moment, and play. It
  // does NOT arm the look-ahead: ttsOnCue does, and did before today too;
  // this line had been describing a neighbour's job for three releases.
  // Past this much into a line, the line was not entered by playing into it.
  // The competitor uses one second; so do we. Below it, starting from the top
  // is right even though we are late: the opening words of a translation are
  // the ones worth having.
  const TTS_SEEK_IN_MS = 1000;
  function ttsPlay(idx, cue, audio, url, myEpoch, enteredAtMs) {
    // These bytes have exactly one owner. Until the line takes over that owner
    // is this call; afterwards it is ttsBlobUrl, which ttsStop and the next
    // takeover know how to free. Every way out has to pass through release(),
    // and three of them did not: audio that failed to decode counted a skip
    // and walked away, a reply that arrived after a stop returned early, and
    // audio that never fired any event at all was simply never spoken of
    // again. Each one pinned its blob for the life of the tab.
    let owned = url;
    const release = () => {
      // Only if this call still owns the slot. Two ttsPlay calls can exist for
      // the same cue index: seek back to a line that was skipped, and the
      // "behind me" sweep below never ran for it, and a bare delete lets the
      // older one's 4s deadline evict the younger one's entry, after which
      // stopping can no longer reach the younger one's bytes. The same
      // deadline also charges a skip and an error reason against a line that
      // is playing perfectly well.
      if (ttsPendingRelease.get(idx) === release) ttsPendingRelease.delete(idx);
      if (!owned) return;
      try { URL.revokeObjectURL(owned); } catch (_e) { /* ignore */ }
      owned = "";
    };
    // Anything still waiting to start that is BEHIND this line will never
    // start: the cue it belonged to has gone by. Freeing it here is what keeps
    // the waiting room from filling up on a run of short lines, where a line
    // can sit out its whole metadata deadline while three more begin.
    for (const [k, rel] of Array.from(ttsPendingRelease)) if (k < idx) rel();
    // Stopping has to be able to reach this too. Between here and takeover the
    // only reference to these bytes is inside this call, so ttsStop, which
    // knows about ttsBlobUrl and about the window, and nothing else: could
    // not free a line that was still waiting to start. Turning read-aloud off
    // mid-track left one blob behind per line in flight.
    ttsPendingRelease.set(idx, release);
    // What the arm decided, for the cut row: how much tail the previous line
    // still had (wanted) and how much of that the debt budget let us wait out
    // (waited). wanted>waited is the capped cut the D113 instrumentation reads
    // offline: the join with the arm row used to be by-hand (planned-vs-
    // actual, four-way review C1).
    let armWantedMs = 0, armWaitedMs = 0;
    let takeoverTimer = 0;
    const takeover = () => {
      takeoverTimer = 0;
      // Released while it waited (stopped, swept, or its bytes turned out
      // dead): the blob URL is gone, so there is nothing left to put on air.
      if (!owned) return;
      if (myEpoch !== ttsEpoch || !ttsClaimStillCurrent(idx)) {
        release();                 // superseded while waiting: never played
        return;
      }
      // The same door the built-in path has: a paused video (scrubbing the
      // bar while paused still ticks the cue loop) or an advert is not a
      // moment to start talking, duck, or set a fit (D156).
      const vv0 = getVideo();
      if (!vv0 || vv0.paused || isAdShowing()) {
        ttsTraceAdd({ k: "skip", i: idx, why: vv0 && vv0.paused ? "paused" : "ad" });
        release();
        return;
      }
      // How far behind this line is starting, measured off the video's own
      // clock. Everything that made it late is already in the number: the
      // wait for the last line's tail, a slow decode, a late reply.
      ttsDebtMs = Math.min(TTS_DEBT_MAX_MS, ttsLatenessMs(idx));
      const prev = ttsAudio, prevUrl = ttsBlobUrl;
      if (prev && !prev.paused && !prev.ended) {
        const cutMs = isFinite(prev.duration)
          ? Math.max(0, Math.round((prev.duration - prev.currentTime)
              / (prev.playbackRate || 1) * 1000))
          : -1;
        // Under a syllable's worth left is not a cut: it is the grace timer
        // and the `ended` event finishing in a dead heat, with the takeover
        // first by a frame. Recording that as a cut (and counting it overrun)
        // made the tool report a loss nobody could hear.
        if (cutMs < 0 || cutMs >= 120) {
          ttsOverran++;   // cut by the next line: counted, not acted on
          // No "who was cut" index here: ttsSpokenIdx is already the NEW
          // line's by claim time, and naming the wrong line reads as fact.
          // The cut line is the one the previous fit row belongs to.
          ttsTraceAdd({ k: "cut", by: "take", i: idx, cutMs: cutMs,
            wanted: Math.round(armWantedMs), waited: Math.round(armWaitedMs) });
        } else {
          ttsTraceAdd({ k: "end", i: -1 });   // finished to the sample; the
                                              // takeover just beat the event
        }
      }
      if (prev) { try { prev.pause(); } catch (_e) { /* ignore */ } }
      if (prevUrl) { try { URL.revokeObjectURL(prevUrl); } catch (_e) { /* ignore */ } }
      ttsAudio = audio;
      ttsBlobUrl = url;
      if (ttsPendingRelease.get(idx) === release) ttsPendingRelease.delete(idx);
      owned = "";                  // ttsBlobUrl owns it from here
      audio.volume = Math.max(0, Math.min(1, settings.ttsVolume / 100));
      audio.addEventListener("ended", () => {
        if (myEpoch !== ttsEpoch || ttsAudio !== audio) return;
        ttsTraceAdd({ k: "end", i: idx });
        ttsDuckOffOrHold(idx);       // a near-touching next line keeps the duck
      });
      // Kept so a mid-line duck-depth change can be re-sent WITH it: the fit is
      // what holds this line's video slow-down, and a duck message without it
      // reads as "this line fits" and restores the rate (inject shareRate).
      ttsFit = ttsFitFor(audio, cue, ttsWindowEnd(idx));
      // Dropped into the middle of a line: start the speech from where the
      // line has got to. Read from the top it would be talking about something
      // already watched past, and it would run over everything after it: the
      // fit maths cannot rescue that, because a whole sentence does not
      // compress into the seconds of cue that are left. What is left to say
      // should take exactly as long as what is left to watch.
      if (enteredAtMs > TTS_SEEK_IN_MS) {
        const vv = getVideo();
        const nx = ttsWindowEnd(idx);
        const winEnd = nx && nx.start != null ? nx.start
          : (cue && cue.end != null ? cue.end : 0);
        const leftS = vv && winEnd
          ? Math.max(0, (winEnd - vv.currentTime * 1000) / 1000) / (vv.playbackRate || 1) : 0;
        const dur = audio.duration || 0;
        const skip = dur - leftS * (audio.playbackRate || 1);
        if (isFinite(skip) && skip > 0.2 && dur > 0.3) {
          try { audio.currentTime = Math.min(skip, dur - 0.05); }
          catch (_e) { /* not seekable: it starts from the top, as before */ }
        }
      }
      ttsDuck(true, ttsFit);
      // Counted when it is heard, like the built-in path's `start`: a play()
      // the browser refuses must not read as a line spoken.
      audio.addEventListener("playing", () => {
        if (myEpoch === ttsEpoch) { ttsSpoken++; ttsFailRun = 0; }
      }, { once: true });
      // Only the line still on air may lift the duck: a refused play() that
      // settles after the next line took over would un-duck under it.
      audio.play().catch(() => { if (myEpoch === ttsEpoch && ttsAudio === audio) ttsDuck(false); });
    };
    const arm = () => {
      // Let the sounding line finish, and charge the wait to the drift budget.
      // A line cut mid-syllable is the louder wrong, and the budget is what
      // keeps "let it finish" from drifting away for good: the wait is granted
      // in full while the debt it would leave stays under the cap, and once
      // the cap is reached the tail is cut, but at the cap, not at 400ms.
      //
      // Waiting is only half of it. The line that waits is then sized against
      // a window that runs past its own cue end by whatever budget is left
      // (ttsFitFor), so it hurries a little and hands the gap after it back.
      // That is the repayment; without it this would just be a slower start.
      const prev = ttsAudio;
      const prevLeft = prev && !prev.paused && !prev.ended && isFinite(prev.duration)
        ? Math.max(0, (prev.duration - prev.currentTime) / (prev.playbackRate || 1) * 1000)
        : 0;
      const lateNow = ttsLatenessMs(idx);
      // Spans (tlang's merged sentences) get the longer cap: see the constant.
      const spanHere = !!(cueToSpan && speechSpans && cueToSpan[idx] != null);
      let canWait = Math.max(0,
        (spanHere ? TTS_SPAN_WAIT_MAX_MS : TTS_DEBT_MAX_MS) - lateNow);
      // Never wait past this line's OWN window: a takeover that lands after
      // the next line's start is refused by ttsClaimStillCurrent, and the
      // line that politely waited vanishes without a count or a trace row.
      // That hole predates the longer cap; the cap doubles the exposure, so
      // the wait now leaves at least enough room to actually speak.
      const vw = getVideo();
      const nxw = ttsWindowEnd(idx);
      if (vw && nxw && nxw.start != null) {
        const roomWall = (nxw.start - vw.currentTime * 1000)
          / (vw.playbackRate || 1) - 150;
        canWait = Math.min(canWait, Math.max(0, roomWall));
      }
      const wait = Math.min(prevLeft, canWait);
      armWantedMs = prevLeft;
      armWaitedMs = wait;
      ttsTraceAdd({ k: "arm", i: idx, left: Math.round(prevLeft),
        late: Math.round(lateNow), wait: Math.round(wait),
        g: wait >= prevLeft && prevLeft > 0 });
      // Under a frame's worth of budget is not a wait, it is a stutter.
      if (wait > 30) takeoverTimer = setTimeout(takeover, wait + 30);
      else takeover();
    };
    // Audio that cannot be decoded. Two shapes, both silent until now:
    // metadata never arrives, so `arm` is never called and the line is skipped
    // without a word; or decoding fails after play() already resolved, and the
    // duck stays down: the video's own sound held at the read-aloud level with
    // nothing reading, until the switch is turned off or the video changes. A
    // provider whose bytes we have never heard (the two that have never been
    // called for real) is exactly where this would show up.
    let metaTimer = 0;
    const onDead = () => {
      clearTimeout(metaTimer);
      clearTimeout(takeoverTimer); takeoverTimer = 0;
      // Freed before it went on air (the sweep for lines behind, a stop):
      // revoking its blob makes the element fire "error", and that is our
      // own doing, not the voice service failing. Counting it ran two quick
      // lines into the browser-voice fallback on a service that was fine.
      if (!owned && ttsAudio !== audio) return;
      release();
      if (myEpoch !== ttsEpoch) return;
      if (ttsAudio === audio) ttsDuck(false);
      ttsSkipped++;
      ttsTraceAdd({ k: "skip", i: idx, why: "dead" });
      // Latest wins. The question the status line answers is "what is going
      // wrong now", and a first-wins reason outlives the fault it named.
      ttsErr = "noAudio";
      ttsFailRun++;
      ttsMaybeFallback(ttsErr);       // from the next line on
    };
    audio.addEventListener("error", onDead, { once: true });
    // A line fetched ahead had its Audio built cues ago, in ttsDecode. If those
    // bytes were undecodable the error event has ALREADY fired and will not
    // fire again, duration is NaN, and loadedmetadata is never coming, so
    // without this the line sits out the whole 4s deadline before it is
    // counted, and nothing refills the window while it waits. On a provider
    // whose bytes Chrome cannot decode that is every line.
    if (audio.error) { onDead(); return; }
    // …and the third shape, which fires nothing at all: metadata that simply
    // never arrives. There was no deadline on it, so that line waited forever
    // - silent, uncounted, and still holding its bytes. These are blob URLs
    // already in memory, so four seconds is not a slow decode, it is a decode
    // that is not going to happen.
    metaTimer = setTimeout(() => {
      if (!owned) return;          // already on air, or already released
      onDead();
    }, TTS_META_MS);
    if (isFinite(audio.duration) && audio.duration > 0) { clearTimeout(metaTimer); arm(); }
    else audio.addEventListener("loadedmetadata", () => {
      clearTimeout(metaTimer);
      if (myEpoch !== ttsEpoch) { release(); return; }
      arm();
    }, { once: true });
  }

  // The browser's own voices, spoken here because a service worker has no
  // speechSynthesis. No Audio element, so three things this path cannot do and
  // does not pretend to: there is no duration until it has finished, so the
  // video is never slowed to fit a line; there is no blob to cache; and the
  // read-aloud volume rides the utterance instead of an element. Ducking still
  // works: that is a message to inject.js and has nothing to do with how the
  // sound is made.
  let localUtter = null;
  let localStartedAt = 0;       // when the CURRENT utterance began speaking
  let localEstMs = 0;           // its estimated length at its rate
  let localDeferTimer = 0;      // one pending "start after the last word" slot
  // Chrome loads the machine's voice table asynchronously: the first call
  // returns an empty array and the list announces itself later on
  // "voiceschanged". Asking once at load starts that fetch long before the
  // first cue; the cached copy is what the lookup below reads. Without it a
  // cue arriving during the gap finds nothing, and the line is spoken by the
  // default voice while the menus name the one that was picked.
  let localVoices = [];
  let localVoicesTake = null;    // the voiceschanged listener, so goOrphan can drop it
  (function primeLocalVoices() {
    try {
      const synth = typeof window !== "undefined" && window.speechSynthesis;
      // Somebody else's pause is still our silence, and the flag outlives the
      // page that set it: a previous instance of this script (or another
      // extension) can have been torn down mid-pause, and nothing else will
      // ever clear it. Costs nothing when the engine is already running.
      try { if (synth) synth.resume(); } catch (_e) { /* ignore */ }
      if (!synth) return;
      const take = () => {
        if (orphaned) return;         // an orphaned script keeps no state warm
        try { localVoices = synth.getVoices() || []; } catch (_e) { /* keep the last good list */ }
      };
      take();
      localVoicesTake = take;
      synth.addEventListener("voiceschanged", take);
    } catch (_e) { /* no local engine here: the API path is unaffected */ }
  })();
  // One rulebook for "which machine voice will speak": the live list when it
  // answers, the primed copy when it does not, the stored name first, then a
  // voice that at least speaks the language (the system default is chosen for
  // the SYSTEM: an English voice reading Chinese is its ordinary outcome).
  // Extracted so the sizing can ask about the voice BEFORE speaking: whether
  // it is a networked one decides the window budget below.
  function pickLocalVoice(synth, voiceName, lang) {
    const all = (synth.getVoices() || []);
    const pool = all.length ? all : localVoices;
    let v = voiceName ? pool.find((x) => x && x.name === voiceName) : null;
    if (!v && pool.length) {
      const base = String(lang || "").split("-")[0].toLowerCase();
      const speaks = (x) => x && String(x.lang || "").toLowerCase().split("-")[0] === base;
      // A voice that stays on this machine first. The stored voice can vanish
      // (a system update, another computer); the fallback must not quietly
      // turn "nothing leaves this machine" into a networked voice: the
      // privacy page says the text goes only where the user chose.
      v = pool.find((x) => speaks(x) && x.localService) || pool.find(speaks);
    }
    return v || null;
  }
  function ttsSpeakLocal(text, lang, voiceName, myEpoch, idx) {
    const synth = window.speechSynthesis;
    if (!synth) {
      ttsSkipped++; ttsErr = "noSynth"; ttsFailRun++;
      ttsTraceAdd({ k: "skip", i: idx, why: "nosynth" });
      return;
    }
    // Size the line BEFORE speaking it, from the estimate the watchdog already
    // trusts. This path shipped with none of the audio path's three tiers:
    // rate never set, fit never sent, cancel() unconditional, so on the
    // engine every fresh install starts with, a dense line lost its last words
    // to the next one, every time. The estimate is rough; the tiers only need
    // it to be the right order of magnitude.
    const est = Math.max(300, String(text || "").length * ttsLocalCharMs(text));
    // The watchdog keeps the generous ceiling: it guards against a voice that
    // never fires `end`, and releasing the duck early is the worse fault there.
    const estGuard = Math.max(est, String(text || "").length * TTS_LOCAL_PER_CHAR_MS);
    let rate = 1, fit, estAtRate = est;
    const doSpeak = () => {
    // The full set of guards, not just the epoch. The QA round found every
    // one of these missing here (the audio takeover got the same pause/ad
    // door in D156's review, not before): a
    // grace timer that expired during a pause spoke over the frozen frame
    // (doSpeak's resume() even pulled the engine back up to do it), an ad or
    // the switch going off mid-defer changed neither epoch nor claim, and a
    // catch-up already checks the same list one layer up. Same answers, same
    // door.
    if (myEpoch !== ttsEpoch || orphaned || !settings.ttsEnabled) return;
    const vv = getVideo();
    if (!vv || vv.paused || isAdShowing()) return;
    // Sized HERE, not when the wait began: the audio path measures its window
    // at takeover time, and a deferred line that measured early spoke at a
    // rate chosen for a window that no longer existed: the grace ate the
    // margin its own maths had counted on, and a same-cue seek during the
    // wait had the same effect for free.
    // Same measurement as the audio takeover, at the same moment: how late
    // this line is going on air, off the video's own clock.
    if (idx != null) ttsDebtMs = Math.min(TTS_DEBT_MAX_MS, ttsLatenessMs(idx));
    const nx = idx != null ? ttsWindowEnd(idx) : null;
    // Networked built-ins ("Google …", localService === false) fetch their
    // audio between speak() and `start` (seconds, measured live (D34)) and
    // that latency burns the very window this sizing counts on: the line then
    // overruns and the next one cuts it, however right the maths were.
    // Budget the hole up front: the measured average once one exists, a
    // conservative default before it. A machine voice starts at once.
    const chosenVoice = pickLocalVoice(synth, voiceName, lang);
    let localSpeakAt = 0;
    const netPenalty = chosenVoice && chosenVoice.localService === false
      ? Math.min(TTS_LOCAL_NET_PENALTY_MAX, ttsLocalNetEma || TTS_LOCAL_NET_PENALTY_MS)
      : 0;
    const ownMs = nx && nx.start != null
      ? Math.max(300, nx.start - vv.currentTime * 1000 - netPenalty) : 0;
    // Same base-rate rule as ttsFitFor: never size against our own slowdown.
    const vRate = ttsUserBase || vv.playbackRate || 1;
    const ownNeed = ownMs ? (est * vRate) / ownMs : 0;
    ttsCruiseNote(ownNeed);                             // structural need
    let leftMs = ownMs, needRate = ownNeed;
    // Same last-tier rule as the audio path, on half the budget: this length
    // is an estimate, not a measurement, and the rate cannot be changed once
    // the voice is speaking: an underestimate here becomes debt that nothing
    // can work off. Half a budget it may be wrong about beats a whole one it
    // cannot correct.
    rate = 1; fit = undefined;
    const rateCap = ttsRateMaxFor(vRate);           // same rate-following
    if (ownNeed > rateCap / TTS_VIDEO_FLOOR && ownMs) {   // ceiling as audio
      fit = settings.ttsComplete                    // same complete-mode floor
        ? Math.max(vRate * TTS_COMPLETE_FLOOR,      // as the audio path above
            Math.min((rateCap * ownMs) / est, vRate * TTS_VIDEO_FLOOR))
        : vRate * TTS_VIDEO_FLOOR;                  // same free tier first
      const wallHave = ownMs / fit;
      const wallWant = est / rateCap;
      const borrow = Math.min(Math.max(0, wallWant - wallHave),
        Math.max(0, TTS_DEBT_MAX_MS - ttsDebtMs) * 0.5);
      leftMs = (wallHave + borrow) * fit;
      needRate = est / (wallHave + borrow);
    }
    const base = ttsBaseRateFor(vRate, rateCap);   // same tempo-following
    rate = base;                                    // rule as the audio path
    if (needRate > base) {
      rate = Math.min(rateCap, needRate);           // no urgent gear on an
      if (needRate > rateCap && fit == null) {      // estimate (deliberate)
        fit = (rateCap * leftMs) / est;
      }
    }
    if (ttsDebtMs > TTS_DEBT_CLEAR_MS) rate = ttsCruiseSpeech(rate, rateCap, base);
    if (ttsCruising) {
      rate = ttsCruiseSpeech(rate, rateCap, base);
      fit = ttsCruiseFit(fit, vRate);
    }
    if (settings.ttsFollowSpeed) rate = base;      // locked, as the audio path
    estAtRate = est / rate;
    // The cancel below is this path's takeover: when OUR utterance is still
    // mid-line, note how much of it the estimate says was thrown away.
    if (localUtter && localStartedAt) {
      const rem = localEstMs - (Date.now() - localStartedAt);
      if (isFinite(rem) && rem > 150) {
        // Same event as the audio path's takeover cut, so the same counter:
        // `over` used to describe only one of the two engines, and the local
        // half's cut tails were invisible in every diagnostic read.
        ttsOverran++;
        ttsTraceAdd({ k: "cut", by: "lcancel", i: idx, cutMs: Math.round(rem) });
      }
    }
    ttsTraceAdd({ k: "lfit", i: idx, vt: Math.round(vv.currentTime * 1000),
      est: Math.round(est), left: Math.round(leftMs), own: Math.round(ownMs),
      pen: netPenalty, debt: Math.round(ttsDebtMs),
      need: Math.round(needRate * 100) / 100, rate: Math.round(rate * 100) / 100,
      fit: fit == null ? -1 : Math.round(fit * 100) / 100, cru: ttsCruising });
    try { synth.cancel(); } catch (_e) { /* ignore */ }
    // Somebody else's pause is still our silence. The flag is global: another
    // extension, a stray call, our own pause across a video change, and a
    // speak() into a paused engine queues without a sound. Costs nothing when
    // it is already running. Safe HERE because the guards above just refused
    // a paused video: this cannot be the arm that lifts our own follow-pause.
    try { synth.resume(); } catch (_e) { /* ignore */ }
    const u = new SpeechSynthesisUtterance(text);
    if (lang) u.lang = lang;
    u.rate = rate;
    u.volume = Math.max(0, Math.min(1, settings.ttsVolume / 100));
    // Chosen once, above, where the sizing needed to know whether the voice
    // is networked; the rulebook lives in pickLocalVoice.
    if (chosenVoice) u.voice = chosenVoice;
    // The guard comes FIRST. cancel() makes Chrome fire end on the utterance it
    // stopped, and that end lands after the next line has already armed its own
    // watchdog: clearing the timer before checking whose end this is would let
    // every line disarm the one after it.
    const done = () => {
      if (myEpoch !== ttsEpoch || localUtter !== u) return;
      clearTimeout(localTimer);
      localTimer = 0;
      localUtter = null;
      localStartedAt = 0;
      ttsDuckOffOrHold(idx);         // a near-touching next line keeps the duck
    };
    // The line never began. Not the same event as done(): nothing was said, so
    // it is a skip with a reason rather than a line that finished, and the
    // utterance is STILL QUEUED, so it has to be stopped here. Left alone it
    // starts late and speaks its whole line at full volume over a video that
    // has just been given its sound back.
    const neverBegan = () => {
      if (myEpoch !== ttsEpoch || localUtter !== u) return;
      ttsSkipped++;
      ttsTraceAdd({ k: "skip", i: idx, why: "neverBegan" });
      ttsErr = "noAudio";
      ttsFailRun++;
      try { synth.cancel(); } catch (_e) { /* nothing left to stop */ }
      done();
    };
    u.addEventListener("end", () => {
      if (myEpoch === ttsEpoch && localUtter === u && localStartedAt) {
        const real = Date.now() - localStartedAt;
        ttsLocalCharLearn(text, real, rate);
        ttsTraceAdd({ k: "lend", i: idx, est: Math.round(estAtRate), real: Math.round(real) });
      }
      done();
    });
    u.addEventListener("error", done);
    // Chrome does not always fire `end` for a local utterance: a long known
    // quirk of speechSynthesis, and there is no `ended` element to fall back
    // on here as there is on the audio path. Without a watchdog the duck stays
    // down for good: the video's own sound sits at the read-aloud level with
    // nothing reading, until read-aloud is switched off or the video changes.
    //
    // Two clocks, because there are two ways for this to go quiet. The
    // estimate below is of SPEECH, so it may only start when the speech does:
    // Chrome's own "Google …" voices fetch their audio, and seconds can pass
    // between speak() and the first sound. Timing that gap as if it were
    // speech gave the video its sound back before the voice had said a word,
    // and then the voice talked under it for the whole line. Until `start`
    // arrives the only thing worth guarding against is a line that never
    // begins at all, and the ceiling covers that.
    u.addEventListener("start", () => {
      if (myEpoch !== ttsEpoch || localUtter !== u) return;
      // A line counts as read when it starts being read. Counting it at
      // handover instead made the one engine that ships by default incapable
      // of reporting its own commonest failure: Chrome's cancel-then-speak
      // wedge leaves speechSynthesis accepting utterances and making no
      // sound, and every silent line both raised "spoken" and reset the run
      // of failures, so the popup said "read-aloud on, twelve lines, none
      // skipped" over total silence.
      ttsSpoken++;
      ttsFailRun = 0;
      localStartedAt = Date.now();
      localEstMs = estAtRate;          // honest: this answers "how much is left"
      // Feed the start-latency budget with what actually happened: only for
      // networked voices; a machine voice's ~0 would drag the average under
      // what the "Google …" voices really cost.
      if (localSpeakAt && chosenVoice && chosenVoice.localService === false) {
        const lat = Date.now() - localSpeakAt;
        if (lat >= 0 && lat < 15000) {
          ttsLocalNetEma = ttsLocalNetEma
            ? Math.round(0.7 * ttsLocalNetEma + 0.3 * lat) : lat;
        }
      }
      clearTimeout(localTimer);
      // The GUARD estimate, not the honest one. This timer exists for a voice
      // that never fires `end`; firing it early is not a small error, because
      // done() hands the slot back and the next line then cancel-then-speaks
      // over an utterance that is still sounding: the wedge documented on the
      // `start` handler, heard as total silence. Measured 2026-09-10: with the
      // honest Latin ruler here (80ms/char) the watchdog fired at a third of a
      // real English line and every browser voice went quiet.
      localTimer = setTimeout(done, Math.min(TTS_LOCAL_MAX_MS,
        Math.max(TTS_LOCAL_MIN_MS,
          // Slack past the tuned ceiling: the estimate's fixed overheads do
          // not shrink with rate, and some machine voices clamp the rate we
          // asked for: a halved watchdog then un-ducked mid-sentence.
          rate > TTS_RATE_MAX ? (estGuard / rate) * 1.25 + 150 : estGuard / rate)));
    });
    localUtter = u;
    clearTimeout(localTimer);
    localTimer = setTimeout(neverBegan, TTS_LOCAL_START_MS);
    // Mirror the audio path's takeover: the module-level fit is what a live
    // duck-depth change resends. Without it, dragging the original-volume
    // slider during local speech shipped a fitless duck and undid the slowdown.
    ttsFit = fit;
    ttsDuck(true, fit);            // sized up front, same three tiers as audio
    localSpeakAt = Date.now();
    try { synth.speak(u); } catch (_e) { neverBegan(); }
    };
    // GRACE: the audio path has let a finishing line say its last word since
    // the takeover was written; this path cancelled it mid-syllable. When OUR
    // utterance is speaking and its estimate says it is within a breath of
    // done, wait that breath out. Only ours: a foreign utterance has no
    // estimate and keeps the old behaviour. Newest line wins the one slot:
    // a third line clears the wait and re-decides.
    clearTimeout(localDeferTimer);
    localDeferTimer = 0;
    if (localUtter && localStartedAt) {
      const remain = localEstMs - (Date.now() - localStartedAt);
      // Same budget as the audio arm, on this path's estimate, and the same
      // half share of it, for the same reason the sizing above takes half.
      const lateNow = idx != null ? ttsLatenessMs(idx) : 0;
      const graceMax = Math.max(TTS_LOCAL_GRACE_MS,
        Math.min(900, (TTS_DEBT_MAX_MS - lateNow) * 0.5));
      // Wait for as much of the tail as the budget covers. A tail longer than
      // that is still cut, but the part that was waited out was said, where
      // an all-or-nothing test threw the whole tail away over one ms.
      const wait = Math.min(remain, graceMax);
      if (wait > 30) {
        ttsTraceAdd({ k: "ldefer", left: Math.round(remain),
          wait: Math.round(wait), gm: Math.round(graceMax) });
        const myClaim = ttsSpokenIdx;
        localDeferTimer = setTimeout(() => {
          localDeferTimer = 0;
          if (ttsSpokenIdx !== myClaim) return;   // a newer line took the slot
          doSpeak();                              // …which re-checks everything else
        }, wait + 40);
        return;
      }
    }
    doSpeak();
  }

  function ttsOnCue(idx, cue, enteredAtMs) {
    if (!settings.ttsEnabled || orphaned) return;
    if (idx === ttsSpokenIdx) return;
    // An EARLIER line coming back while playing forward is an overlap (a long
    // cue still open under a short one that just ended), not a new line: it
    // was read already. A seek back clears ttsSpokenIdx, so re-reading after
    // a jump still works.
    if (ttsSpokenIdx >= 0 && idx < ttsSpokenIdx) return;
    const text = cueSpeechText(idx);
    // Claim this line's audio BEFORE the window slides past it: the fill
    // drops everything at or behind the cue on air, this one included.
    const pre = text ? ttsAheadTake(idx, text) : null;
    // Nothing to speak (a stage note, a lyric marker, a translation that
    // deduped away), but the window still has to move. That return used to be
    // above the fill, which meant a run of such lines left the window frozen
    // and stale, and the next real line paid a full round trip.
    if (text == null) { ttsFillAhead(idx); return; }
    // Not ready at cue start: skipped, never caught up on. Same reason the
    // fill still runs: a line whose own translation has not landed is exactly
    // the case the chain has to survive.
    if (!text) {
      ttsSkipped++;
      ttsTraceAdd({ k: "skip", i: idx, why: "noText" });
      const g = cueToGroup && cueToGroup[idx] != null ? cueToGroup[idx] : -1;
      if (g >= 0) {
        if (g === ttsSkipGroup) ttsSkipCharged++;
        else { ttsSkipGroup = g; ttsSkipCharged = 1; }
      }
      ttsFillAhead(idx);
      return;
    }
    // A sentence group hands the same translation to every cue it covers, and
    // this used to dedupe on the cue index alone, so a three-cue group read
    // one sentence three times. Only inside the group: the same words in a
    // later group are a real repetition and get said again.
    if (ttsSpokenIdx >= 0 && text === ttsSpokenText && cueToGroup &&
        cueToGroup[idx] != null && cueToGroup[idx] === cueToGroup[ttsSpokenIdx]) {
      // The claim above took this line out of the window and out of its byte
      // accounting, so nothing else can reach it any more, not ttsStop, not
      // the next fill. Whatever this path decides, the bytes go back here or
      // they are held until the tab closes.
      if (pre) { try { URL.revokeObjectURL(pre.url); } catch (_e) { /* ignore */ } }
      ttsFillAhead(idx);
      return;
    }
    ttsSpokenIdx = idx;
    ttsSpokenText = text;
    // The line is claimed after all, so the skips billed while its words were
    // missing were provisional: take them back. Only for THIS sentence: a
    // skip in an earlier one was final the moment its window closed.
    if (cueToGroup && cueToGroup[idx] != null && cueToGroup[idx] === ttsSkipGroup) {
      ttsSkipped = Math.max(0, ttsSkipped - ttsSkipCharged);
      // The why-tally must follow, or reasons long since refunded keep the
      // majority vote and the popup names a fault that healed itself. Group
      // refunds only ever charge noText (ttsSkipGroup is set nowhere else).
      ttsSkipWhy.noText = Math.max(0, (ttsSkipWhy.noText || 0) - ttsSkipCharged);
      ttsSkipGroup = -1;
      ttsSkipCharged = 0;
    }
    const myEpoch = ttsEpoch;
    if (ttsLocalFallback) {
      if (pre) { try { URL.revokeObjectURL(pre.url); } catch (_e) { /* ignore */ } }
      ttsSpeakLocal(text, ttsLang(), "", myEpoch, idx);
      return;
    }
    if (pre) {
      ttsPlay(idx, cue, pre.audio, pre.url, myEpoch, enteredAtMs);
      ttsFillAhead(idx);
      return;
    }
    // From here the line on screen needs the network, and the fill is deferred
    // until its reply lands. pump is single-flight per lane and awaits the send
    // inline, so a look-ahead request issued first does not merely queue ahead
    // - it OWNS the lane until it returns, and the urgent job waits out its
    // whole round trip however urgent it is. Arming the look-ahead in the same
    // breath as a line that is already late is the one ordering that makes the
    // lateness worse.
    extCall(() => chrome.runtime.sendMessage(
      // urgent: this is the line on screen. The worker's read-aloud lane sheds
      // what it is allowed to shed while it waits out a rate limit, and an
      // unflagged request is a shedable one, so without this, the one line
      // that has no second chance is the one it throws away.
      { type: "ttsSpeak", text, targetLang: ttsLang(), urgent: true }, (resp) => {
      // The lane is free again whatever the answer was, so the look-ahead goes
      // out now: on every path, including the ones that give up on this line.
      const fillNow = () => {
        if (myEpoch !== ttsEpoch || !settings.ttsEnabled || orphaned) return;
        // activeCueIdx is -1 for every gap BETWEEN cues, and a reply landing in
        // a gap is the ordinary case, not a corner one: the round trip is what
        // overshot the cue in the first place. Gated on it, the window was
        // never armed again for the rest of the video: every line took the
        // network path, every reply arrived in the next gap, and read-aloud
        // went quiet with nothing counted and nothing said, which is the exact
        // failure this whole stack exists to remove. Fall back to the cue this
        // reply was for; it is always a real index.
        ttsFillAhead(activeCueIdx >= 0 ? activeCueIdx : idx);
      };
      if (chrome.runtime.lastError) {
        // The worker went away between the ask and this reply: nothing was
        // said, and the card must not read as if it had been.
        if (myEpoch === ttsEpoch && ttsClaimStillCurrent(idx)) {
          ttsSkipped++; ttsErr = "failed"; ttsFailRun++;
          ttsTraceAdd({ k: "skip", i: idx, why: "worker" });
        }
        fillNow(); return;
      }
      if (myEpoch !== ttsEpoch || !ttsClaimStillCurrent(idx)) { fillNow(); return; }
      // The switch can go off between the ask and this reply: the menu made
      // that a one-press window. The fill already checked it; the speaking
      // path did not, and it is the audible half.
      // Survives mutation, deliberately kept: in today's wiring the menu's own
      // ttsStop (epoch) or onChanged's (also epoch) always gets there first,
      // so no rig scenario can make this line the only barrier. It stays
      // because every OTHER off-path is one refactor away from opening the
      // race this line closes, and the QA review asked for both halves.
      if (!settings.ttsEnabled) { return; }
      if (resp && resp.ok && resp.local) {
        // The keyless local engine: the reply is "say this yourself", so there
        // is nothing a look-ahead could hold. Learn it here: this is the
        // earliest the answer exists, or the window spends two round trips a
        // line on the DEFAULT provider, for the whole video.
        ttsAheadOff = true;
        ttsAheadClear();
        ttsSpeakLocal(text, resp.lang, resp.voice, myEpoch, idx);
        return;
      }
      if (!resp || !resp.ok || !resp.b64) {
        // "stale" is the worker saying it retired this job because a newer
        // line arrived: the extension's own doing, not the provider's. Two
        // tabs playing at once can produce it while THIS cue is still on
        // screen, and reporting it would paint a red "connection failed" for
        // something nothing is wrong with.
        if (!resp || resp.code !== "stale") {
          // Keep going (one bad line must not stop the run) but remember WHY,
          // so the popup can say it instead of leaving the user with silence.
          ttsSkipped++;
          ttsTraceAdd({ k: "skip", i: idx,
            why: (resp && resp.code) || "failed" });
          ttsErr = (resp && resp.code) || "failed";
          ttsFailRun++;
          if (ttsMaybeFallback(ttsErr) && ttsClaimStillCurrent(idx)) {
            ttsSpeakLocal(text, ttsLang(), "", myEpoch, idx);
            return;
          }
        }
        fillNow();
        return;
      }
      try {
        const d = ttsDecode(resp.b64, resp.mime);
        ttsPlay(idx, cue, d.audio, d.url, myEpoch, enteredAtMs);
      } catch (_e) {
        // Bytes that will not decode at all. This only gave the video its sound
        // back (no skip counted, no reason kept) while ttsSpokenIdx had
        // already been written, so the line was never retried either. It
        // vanished, and the popup went on saying nothing was wrong. Its
        // neighbour two lines up, the Audio element that fails LATER, has
        // reported all three since it was written; there is no reason for the
        // earlier failure to be quieter than the later one.
        ttsSkipped++;
        ttsTraceAdd({ k: "skip", i: idx, why: "decode" });
        ttsErr = "noAudio";
        ttsFailRun++;
        ttsDuck(false);
        if (ttsMaybeFallback(ttsErr) && ttsClaimStillCurrent(idx)) {
          ttsSpeakLocal(text, ttsLang(), "", myEpoch, idx);
          return;
        }
      }
      fillNow();
    }));
  }

  function cueTick() {
    if (!settings.enabled || !cueList) return;
    const video = getVideo();
    if (!video) return;
    ttsFollowPause(!!video.paused);
    // An advertisement is not this video. Treated exactly like a gap between
    // cues (clear the overlay, stop the line) because that is what it is:
    // a stretch of time this track has nothing to say about.
    if (isAdShowing()) {
      // Also in a gap between cues: a finishing line or a duck hold window
      // would otherwise talk over the advert until it ended by itself.
      if (activeCueIdx !== -1 || ttsSpokenIdx >= 0 || ttsHoldTimer) {
        activeCueIdx = -1;
        activeGroupIdx = -1;
        forceBlankLines();
        ttsStop();
      }
      ttsTickVid = -1;      // the ad runs its own clock; leaving it is not a jump
      return;
    }
    // Sample the viewer's own rate only while nothing of ours is on the rate:
    // we are asking for nothing AND inject says it is holding nothing. The
    // second half is the one the element cannot supply: clearing a fit and
    // the player giving the rate back are different moments, and the ticks
    // between them read exactly like a viewer who chose 0.85. The old gate
    // asked "is a fit applied", which a dense stretch keeps true on every
    // line, so it was shut for the whole passage (采样器根修-方案 §二 bug 1);
    // inject's report is what covers that stretch now.
    //
    // AFTER the advert check, not before it. An advert plays at its own rate,
    // and the stop above has just cleared our fit, so every tick of every
    // advert used to be sampled as if the viewer had chosen it. Someone
    // watching at 1.5x had that written down as 1.0 by the first ad break,
    // and every line after it was sized against a rate they never picked.
    if (!ttsAsked && !ttsHeld) {
      const live = video.playbackRate || 0;
      if (live > 0) ttsNoteUserBase(live);
    }
    const t = video.currentTime * 1000;
    // Judge the jump BEFORE the cue transition below: the residual of the old
    // place has to be gone before the new place claims the speaker.
    {
      const wall = Date.now();
      if (ttsTickVid >= 0) {
        const expected = video.paused ? 0
          : (wall - ttsTickWall) * (video.playbackRate || 1);
        // 1500, not smaller: the arrow keys move 5s and a double-tap 10s:
        // the jumps worth cutting for are all far past it, while a sub-1.5s
        // scrub usually stays inside the sentence, where cutting is wrong
        // anyway. The 40% term keeps a clamped background tick at 2× honest.
        if (Math.abs((t - ttsTickVid) - expected) > Math.max(1500, 0.4 * expected)) {
          ttsOnTimeJump(t);
        }
      }
      ttsTickWall = wall; ttsTickVid = t;
    }

    if (shadowTick(video, t)) return;
    // Translations arrive after their line is drawn: pick them up in the
    // open transcript too, about once a second (a paused line included).
    if (txRows && txActive >= 0 && Date.now() - txFillAt > 1000) {
      txFillAt = Date.now();
      txFill(txActive - 4, txActive + 40);
    }
    const idx = activeCueIdxAt(t);

    if (idx < 0) {
      if (activeCueIdx !== -1 || pairHoldOrig !== null) {
        clearPairHold();
        activeCueIdx = -1;
        activeGroupIdx = -1;              // no cue ⟹ no group (explicit invariant)
        setOriginal("");
        setTranslation("", "");
      }
      return;
    }

    if (idx === activeCueIdx) return;     // same sentence: no re-render, no jitter
    activeCueIdx = idx;
    if (txRows) txOnCue(idx);
    // set BEFORE rendering: group gtx callbacks paint iff activeGroupIdx matches
    activeGroupIdx = (cueToGroup && cueToGroup[idx] != null) ? cueToGroup[idx] : -1;

    const cue = cueList[idx];
    // Third-language mode puts the reader's own language on this line. When
    // the learning line shows a span's sentence, this one translates the same
    // span, so the two lines say the same thing.
    // On auto-captions both lines show the span (the translation line shows
    // its sentence), so the two always say the same thing at the same time.
    const dspan = displaySpanAt(idx);
    const origToShow = dspan ? dspan.text : cue.text;
    const holdPair = cueAligned == null && !cueSameLang && !hasCachedTrans(idx);
    if (holdPair) {
      // Request translation first, then hold orig briefly so both lines appear
      // together when the reply arrives within PAIR_SYNC_MS.
      renderTranslationForCue(idx, cue);
      armPairHold(origToShow);
    } else {
      clearPairHold();
      setOriginal(origToShow);
      renderTranslationForCue(idx, cue);
    }
    // The reader's own line (third language) first: one request for a dozen
    // lines, so it delays the learning line's look-ahead by one turn only.
    prefetchNative(idx);
    prefetchFrom(idx);                    // warm upcoming translations (gtx mode)
    // How far into this line the playhead already was when the line became the
    // current one. On an ordinary play-through this is one poll interval; after
    // a seek it is however far in the viewer landed. Measured HERE, at the
    // transition, so that a slow synthesis cannot be mistaken for a seek.
    // How far into the LINE, not the slice: a seek landing on the third slice
    // of a sentence is deep into the sentence, and measuring from the slice
    // said "just arrived": the whole sentence then played from the top
    // against a window that only had its tail left.
    ttsOnCue(idx, cue, Math.max(0, t - ttsLineStartMs(idx)));
  }

  // What the translation line shows when there is nothing to translate:
  // nothing (the original line already carries the text), or the text itself
  // when the user hides the original line, so the video still has subtitles.
  function sameLangLine(origText) {
    return settings.showOriginal ? "" : origText;
  }

  // YouTube translates each fragment of a track on its own, and when one
  // sentence spans two cues the whole translation lands in the first: leaving
  // the second holding nothing but the mark that closed it. A line that carries
  // nothing but PUNCTUATION is that stranded tail, not a translation of the
  // words beside it. Two things it deliberately is not: a symbol is not a mark
  // (a music cue's "♪" is that cue's own line, and ♪ is a symbol, not
  // punctuation), and "..." -> "……" is a real translation, so the ORIGINAL has
  // to have had a word in it before any of this applies.
  const WORDISH = /[\p{L}\p{N}]/u;
  const MARKS_ONLY = /^[\p{P}\s]+$/u;

  function isStrandedMark(trans, origText) {
    const t = String(trans || "").trim();
    return !!t && MARKS_ONLY.test(t) && WORDISH.test(String(origText || ""));
  }

  // A "translation" identical to its original adds nothing: this happens when
  // the source language matched the target in a way the upstream lang check
  // could not see. Render it as the same-language case.
  function dedupeTrans(trans, origText) {
    if (trans && origText && trans.trim() === origText.trim()) {
      return sameLangLine(origText);
    }
    return trans;
  }

  function displaySpanAt(idx) {
    if (!cueToDisplaySpan || !displaySpans || cueToDisplaySpan[idx] == null) return null;
    return displaySpans[cueToDisplaySpan[idx]] || null;
  }

  function renderTranslationForCue(idx, cue) {
    const origText = cue.text;

    // (0) same-language track (flagged by inject.js): nothing to translate.
    // The text already sits on the original line; when that line is hidden,
    // carry it on the translation line so the video still has subtitles.
    if (cueSameLang) {
      setTranslation(sameLangLine(origText), origText);
      return;
    }
    // A hesitation alone ("mm", "uh"): shown as one, not as YouTube's
    // "millimetre" or a translator's guess.
    // (YouTube's translation only: smart sentences translate "hmm" in its
    // sentence, and a span shows its whole sentence.)
    // A span made of nothing but hesitations (an "mm." with a pause on each
    // side gets a span of its own) counts as one too: its span text is empty,
    // and falling through painted YouTube's "毫米。" after all.
    if (cueAligned != null && asrFiller(origText)) {
      const fs = displaySpanAt(idx);
      if (!fs || fillerSpan(fs)) { setTranslation("…", origText); return; }
    }

    // (1) aligned tlang translation: paired by event order in inject.js and
    // carried on the cue itself, so re-sorting cueList cannot desync it.
    if (cueAligned && typeof cue.trans === "string" && cue.trans) {
      // On a scrolling track YouTube translates each fragment alone, and the
      // cut lands wherever the fragment ended: a line reads "…并无本质区别。在"
      // - a whole sentence plus the first character of the next one, stranded.
      // Show the SENTENCE instead, repainted unchanged as its fragments go by.
      // This is what the gtx path has always done with its own sentence groups
      // (see (2) below), so the two engines now read the same way; the original
      // line still scrolls fragment by fragment underneath.
      const span = displaySpanAt(idx);
      if (span) {
        const whole = tlangSpanText(span);
        if (whole) { setTranslation(whole, origText); return; }
      }
      // Spans only exist on a scrolling track (they are built for the voice),
      // so on a MANUAL track this is where the stranded mark arrived on screen:
      // the yellow line under "around the world every year." read "。" for the
      // two seconds that cue was up, wiping the sentence it belongs to. Leave
      // the line alone: the sentence already on it is this cue's sentence,
      // which is exactly what the span path above holds on a scrolling track.
      if (isStrandedMark(cue.trans, origText)) return;
      setTranslation(dedupeTrans(cue.trans, origText), origText);
      return;
    }

    // (1b) tlang present but MISALIGNED (length mismatch): positional indexing
    // would paint wrong-but-plausible lines, so match by timestamp instead.
    // Pick the tcue whose start is closest to this cue's start within a
    // tolerance; if none qualifies, fall through to the gtx/cache path.
    if (tcueList && cueAligned === false) {
      // The same sentence span as the aligned case: the other line shows the
      // span too, and one fragment under it read as a different sentence.
      const span = displaySpanAt(idx);
      if (span) {
        const whole = tlangSpanText(span);
        if (whole) { setTranslation(whole, origText); return; }
      }
      const m = nearestTcue(cue.start);
      if (m) {
        // Same cut, matched by timestamp instead of by index.
        if (isStrandedMark(m.text, origText)) return;
        setTranslation(dedupeTrans(m.text, origText), origText);
        return;
      }
      // no good timestamp match -> fall through (do NOT index positionally)
    }

    // (2) gtx backend (or no usable tlang data).
    if (activeGroupIdx >= 0) {
      // Aligned mode filled a line for this very cue: prefer it, so the
      // translation changes in step with the original.
      const perCue = transCache.get(cueVideoId + " " + idx);
      if (perCue !== undefined) {
        setTranslation(dedupeTrans(perCue, origText), origText);
        return;
      }
      // sentence-group mode: the whole rebuilt sentence translates as one unit.
      // Same text repaints across the group's cues: textContent is idempotent,
      // so there is no visible flicker.
      const gCached = transCache.get(groupKey(activeGroupIdx));
      if (gCached !== undefined) {
        // "" is the group-echo marker (see gtxRequestGroup): this sentence
        // already speaks the target language: render as the same-language
        // case so a hidden original line still leaves visible text.
        setTranslation(gCached === "" ? sameLangLine(origText) : gCached, origText);
        return;
      }
      gtxRequestGroup(activeGroupIdx, true);  // the sentence being watched: fast lane
      return;
    }
    // per-cue path: serves the misaligned-tlang fall-through above.
    const key = cueVideoId + " " + idx;
    const cached = transCache.get(key);
    if (cached !== undefined) {
      setTranslation(dedupeTrans(cached, origText), origText);
      return;
    }
    // Not cached yet: request it now (deduped via transInflight). Prefetch
    // usually warms this ahead of time so it's already cached. Keep the previous
    // translation on screen until the response arrives (gtxRequest paints it).
    gtxRequest(idx);
  }

  // Fire a gtx translation for one cue, deduped by cache + in-flight set, caching
  // the result and painting it iff that cue is still active. Shared by the active
  // (on-demand) path and the look-ahead prefetch.
  function gtxRequest(idx) {
    if (!cueList) return;
    const cue = cueList[idx];
    if (!cue || !cue.text) return;
    const key = cueVideoId + " " + idx;
    if (transCache.has(key) || transInflight.has(idx)) return;
    transInflight.add(idx);
    const reqVid = cueVideoId;
    const reqEpoch = cueEpoch;
    const sent = extCall(() => chrome.runtime.sendMessage(
      { type: "translate", text: cue.text, targetLang: transLang(), urgent: idx === activeCueIdx },
      (resp) => {
        transInflight.delete(idx);
        if (chrome.runtime.lastError) return;       // worker asleep; retried on demand
        if (reqEpoch !== cueEpoch) return;          // loop restarted / re-config
        if (reqVid !== cueVideoId) return;          // navigated away
        if (resp && resp.ok && resp.translated) {
          transCache.set(key, resp.translated);
          if (activeCueIdx === idx) {
            setTranslation(dedupeTrans(resp.translated, cue.text), cue.text);
          }
        }
        // on failure: leave cache empty so it can be retried when next active
      }
    ));
    // The call never left: clear the in-flight mark so nothing waits on a reply
    // that cannot come.
    if (!sent) transInflight.delete(idx);
  }

  // Warm upcoming cues' gtx translations so the translation line is ready the
  // moment a sentence appears: fixes the ~1s lag when tlang is unavailable.
  // Only runs when there is NO tlang data at all (cueAligned == null), i.e. the
  // gtx backend or a tlang failure; aligned/misaligned tlang is handled inline.
  // Window-bounded to stay gentle on the unofficial endpoint.
  function prefetchFrom(startIdx) {
    if (cueSameLang) return;                    // nothing to translate at all
    if (cueAligned != null) return;             // tlang handles the translation
    if (!settings.enabled || !cueList) return;
    if (cueToGroup && sentGroups) {
      // group mode: warm the next few SENTENCES (same ~28s lookahead as the
      // per-cue window, at a third of the requests). The active group itself is
      // handled by renderTranslationForCue on the urgent lane.
      const at = Math.max(0, Math.min(startIdx, cueToGroup.length - 1));
      const g0 = cueToGroup[at];
      if (g0 == null || g0 < 0) return;
      const gEnd = Math.min(sentGroups.length - 1, g0 + PREFETCH_GROUPS);
      for (let g = g0 + 1; g <= gEnd; g++) gtxRequestGroup(g, false);
      return;
    }
    const from = Math.max(0, startIdx);
    const to = Math.min(cueList.length - 1, from + PREFETCH_AHEAD);
    for (let i = from; i <= to; i++) gtxRequest(i);
  }

  // Timestamp-match a translation cue for a given original start (ms), used
  // only when orig/tlang counts differ (cueAligned === false). Returns the
  // closest tcue within tolerance, or null.
  function nearestTcue(startMs) {
    if (!tcueList || !tcueList.length) return null;
    // tcueList is sorted by start (see onCues): binary search, then the
    // neighbour on each side. The earliest of equal starts wins, as before.
    let lo = 0, hi = tcueList.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (tcueList[mid].start < startMs) lo = mid + 1; else hi = mid; }
    let best = null, bestDelta = Infinity;
    for (const j of [lo - 1, lo]) {
      const tc = tcueList[j];
      if (!tc) continue;
      const d = Math.abs(tc.start - startMs);
      if (d < bestDelta) { bestDelta = d; best = tc; }
    }
    if (best) { let j = tcueList.indexOf(best); while (j > 0 && tcueList[j - 1].start === best.start) j--; best = tcueList[j]; }
    // Only trust a match within ~1.2s; re-segmentation shifts starts a little
    // but a far-off match is almost certainly the wrong sentence.
    if (best && bestDelta <= 1200 && best.text) return best;
    return null;
  }

  // Compute an effective end for each (already start-sorted) cue. Handles
  // zero/near-zero-duration cues (extend to the next cue's start, or a floor
  // for the final cue) so they are not treated as a permanent gap.
  function computeCueEnds(list) {
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      let end = c.start + (c.dur > 0 ? c.dur : 0);
      if (c.dur <= 0) {
        // To the next cue, but not across a long silence: a zero-length line
        // followed by a minute of music stayed on screen for that minute.
        if (i + 1 < list.length) end = Math.min(list[i + 1].start, c.start + ZERO_DUR_MAX_MS);
        else end = c.start + ZERO_DUR_FLOOR_MS;
        // guard against a non-positive window if the next cue shares the start
        if (end <= c.start) end = c.start + ZERO_DUR_FLOOR_MS;
      }
      c.end = end;
    }
  }

  // ---- sentence groups (gtx smart-sentence mode) ---------------------------
  // Rebuild sentences from (start-sorted, ends-computed) cues. Boundary rules:
  //   1. sentence-final punctuation on the cue (manual tracks; ASR has none)
  //   2. real speech pause > PAUSE_BREAK_MS: measured word-level, from the
  //      LAST WORD of a cue to the start of the next. ASR rolling windows
  //      overlap by seconds, so cue-gap math is useless; lastOff (from
  //      inject.js) is the only honest pause signal.
  //   3. word/char caps, cutting back at the largest pause seen in the group.
  // Manual tracks degrade naturally to one-cue groups via rules 1 and 2
  // (lastOff === start there, so the "pause" spans the whole cue).
  // The live overlay keeps its groups in module state; export needs the same
  // grouping over a DIFFERENT cue array (the complete track fetched for the
  // download), so the algorithm itself is pure and both callers own their result.
  function buildSentenceGroups(list) {
    const built = computeSentenceGroups(list);
    sentGroups = built.groups;
    cueToGroup = built.cueToGroup;
  }

  // o (optional): { maxWords, maxChars, maxCues, transPunct }. Without it the
  // limits are the sentence caps above (gtx groups, the voice's spans).
  function computeSentenceGroups(list, o) {
    const maxWords = (o && o.maxWords) || MAX_GROUP_WORDS;
    const maxChars = (o && o.maxChars) || MAX_GROUP_CHARS;
    const maxCues = (o && o.maxCues) || Infinity;
    const transPunct = !!(o && o.transPunct);
    const groups = [];
    const toGroup = new Array(list.length);
    const wc = (t2) => t2.split(/\s+/).filter(Boolean).length;
    let s = 0, words = 0, chars = 0, maxPause = -1, maxPauseAt = -1;

    const flush = (endIdx) => {                 // cues [s..endIdx] become a group
      const g = groups.length;
      const parts = [];
      for (let k = s; k <= endIdx; k++) { toGroup[k] = g; parts.push(list[k].text); }
      groups.push({
        startIdx: s, endIdx,
        text: parts.join(" "),
        start: list[s].start, end: list[endIdx].end
      });
      s = endIdx + 1; words = 0; chars = 0; maxPause = -1; maxPauseAt = -1;
    };

    // Word timing (auto-captions) tells real pauses apart; a manual track
    // (lastOff === start on every cue) does not, and used to cut after every
    // cue: "He told me:" and "\"Don't do that.\"" were translated apart, the
    // second without its subject. There a sentence runs on only when the line
    // says so: it hands on (":" ","), a quote is still open, or it stops
    // mid-word with the next line going on in lower case.
    const wordTimed = list.some((c) => typeof c.lastOff === "number" && c.lastOff > c.start);
    // ";" is the Greek question mark: a sentence end in Greek text only.
    const ends = (t2) => (SENT_END_RE.test(t2) && !ABBREV_RE.test(t2)) ||
      (/;\s*$/.test(t2) && /[\u0370-\u03ff\u1f00-\u1fff]/.test(t2));
    const openQuote = (t2) => (t2.split('"').length - 1) % 2 === 1 ||
      [["\u201c", "\u201d"], ["\u00ab", "\u00bb"], ["\u300c", "\u300d"], ["\u300e", "\u300f"]]
        .some(([a, b]) => t2.split(a).length > t2.split(b).length);
    const runsOn = (i, gap) => {
      const c = list[i], next = list[i + 1];
      if (gap > 1000 || i - s + 1 >= Math.min(maxCues, 3)) return false;
      const t2 = c.text.trim(), n = next.text.trim();
      if (/(\.\.\.|…)$/.test(t2)) return /^(\.\.\.|…|\p{Ll})/u.test(n);
      let acc = "";
      for (let k = s; k <= i; k++) acc += list[k].text + " ";
      if (openQuote(acc) && !/["\u201d\u00bb\u300d\u300f]$/.test(t2)) return true;
      if (ends(t2)) return false;
      if (CONT_PUNCT_RE.test(t2) && !/[\u0370-\u03ff\u1f00-\u1fff];$/.test(t2)) return true;
      return /\p{L}$/u.test(t2) && /^\p{Ll}/u.test(n);
    };

    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      words += wc(c.text);
      chars += c.text.length + 1;
      const isLast = i === list.length - 1;
      let pause, brk;
      if (wordTimed) {
        // clamp: defends against a corrupt lastOff earlier than the cue start
        const anchor = Math.max(c.start, typeof c.lastOff === "number" ? c.lastOff : c.start);
        pause = isLast ? Infinity : list[i + 1].start - anchor;
        brk = pause > PAUSE_BREAK_MS || ends(c.text);
      } else {
        const cEnd = typeof c.end === "number" ? c.end : c.start + (c.dur > 0 ? c.dur : 0);
        pause = isLast ? Infinity : list[i + 1].start - cEnd;
        brk = isLast || !runsOn(i, pause);
      }
      if (isLast || brk ||
          (transPunct && typeof c.trans === "string" && SENT_END_RE.test(c.trans)) ||
          i - s + 1 >= maxCues) {
        flush(i);
        continue;
      }
      if (pause > maxPause) { maxPause = pause; maxPauseAt = i; }

      const next = list[i + 1];
      if (words + wc(next.text) > maxWords ||
          chars + next.text.length > maxChars) {
        // over cap: cut at the best pause recorded inside this group, then
        // REPLAY from the cut (s advances every flush ⟹ the loop terminates)
        const cut = maxPauseAt >= s ? maxPauseAt : i;
        flush(cut);
        i = cut;
      }
    }
    return { groups, cueToGroup: toGroup };
  }

  function groupKey(gIdx) { return cueVideoId + " g" + gIdx; }

  // Rolling context for the own-key engines: the sentences just before this
  // one ride along, with their translations where we already have them, so
  // the model can tell who speaks to whom (pronouns, gender, formality) and
  // keeps names and terms as it translated them a moment ago. They are not
  // translated again. A long silence is a new scene: the context stops there.
  // The free engine has nowhere to put context, so it is not sent.
  function joinParts(parts) {
    return parts.reduce((a, b) => (a ? a + joinGap(a, b) + b : b), "");
  }
  function groupTrans(j) {
    const g = sentGroups && sentGroups[j];
    if (!g) return "";
    const whole = transCache.get(groupKey(j));
    if (whole) return whole;
    const parts = [];
    for (let i = g.startIdx; i <= g.endIdx; i++) {
      const p = transCache.get(cueVideoId + " " + i);
      if (!p) return "";
      parts.push(p);
    }
    return joinParts(parts);
  }
  function groupContext(gIdx) {
    if (settings.engine !== "byo" || !sentGroups) return undefined;
    const out = [];
    let after = sentGroups[gIdx] ? sentGroups[gIdx].start : 0;
    for (let j = gIdx - 1; j >= 0 && out.length < CTX_LINES; j--) {
      const g = sentGroups[j];
      if (!g || !g.text) continue;
      if (after - g.end > CTX_GAP_MS) break;
      after = g.start;
      const t = groupTrans(j);
      out.unshift(t ? { s: g.text, t } : { s: g.text });
    }
    return out.length ? out : undefined;
  }

  function clearPendingTimer() {
    if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
  }

  // gtx looks network-dead (blocked endpoint / offline / shields): in auto mode
  // re-request this video with YouTube's own translation so the user still gets
  // a second line. Once per video; a genuine 429/503 never lands here (those
  // are temporary and handled by the background's backoff).
  function maybeFallBackToTlang() {
    if (tlangGated) return;      // the gate outranks this fallback (see injectMode)
    if (gtxFellBack || settings.engine !== "auto") return;
    if (gtxNetFails < GTX_FALLBACK_FAILS) return;
    gtxFellBack = true;
    transCache.clear();
    transInflight.clear();
    groupRetries.clear();
    clearPendingTimer();
    tcueList = null;
    cueAligned = null;
    cueEpoch++;
    activeGroupIdx = -1;
    if (cueTimer) {
      activeCueIdx = -1;
      setTranslation("", "");
    }
    sendConfig();                    // sendConfig sees gtxFellBack -> mode "tlang"
  }

  // One bad answer used to cost the whole sentence: a failed request is asked
  // again "when next active", and a line that stays on screen never becomes
  // active again. A few more tries, further apart, while it is still there.
  const groupRetries = new Map();                 // epoch + group key -> tries so far
  const RETRY_WAITS = [900, 3000, 8000];
  function retryActiveGroup(gIdx, key, epoch) {
    const rkey = epoch + " " + key;
    const n = groupRetries.get(rkey) || 0;
    if (n >= RETRY_WAITS.length) return;
    setTimeout(() => {
      if (orphaned || epoch !== cueEpoch || activeGroupIdx !== gIdx || activeCueIdx < 0) return;
      if (transCache.has(key) || transInflight.has("g" + gIdx)) return;
      if (groupRetries.size > 500) groupRetries.clear();
      groupRetries.set(rkey, n + 1);
      gtxRequestGroup(gIdx, true);
    }, RETRY_WAITS[n]);
  }

  // Translate one sentence group, deduped by cache + in-flight set, painting the
  // result iff a cue of that group is still active. The active sentence goes on
  // the background's urgent lane; prefetch rides the normal lane.
  function gtxRequestGroup(gIdx, urgent) {
    if (!sentGroups || gIdx == null || gIdx < 0 || gIdx >= sentGroups.length) return;
    const g = sentGroups[gIdx];
    if (!g.text) return;
    const key = groupKey(gIdx);
    const ik = "g" + gIdx;           // string, never collides with numeric cue idx
    if (transCache.has(key)) return;
    // Aligned mode already answered for this group if its first cue has a line.
    if (transCache.has(cueVideoId + " " + g.startIdx)) return;
    // The active sentence may sit in the rate-limit queue for a while. Show an
    // honest "…" instead of leaving the PREVIOUS sentence next to new original
    // text (a mismatched pair reads as a wrong translation).
    if (urgent) {
      clearPendingTimer();
      const pVid = cueVideoId, pEpoch = cueEpoch;
      pendingTimer = setTimeout(() => {
        pendingTimer = null;
        if (pEpoch !== cueEpoch || pVid !== cueVideoId) return;
        if (activeGroupIdx !== gIdx || activeCueIdx < 0 || !cueList) return;
        if (transCache.has(key)) return;
        if (transCache.has(cueVideoId + " " + activeCueIdx)) return;   // aligned landed
        setTranslation("…", cueList[activeCueIdx].text);
        watchSlowLine(() => transCache.has(key) || transCache.has(cueVideoId + " " + activeCueIdx), pVid, pEpoch);
      }, PENDING_ELLIPSIS_MS);
    }
    if (transInflight.has(ik)) return;
    transInflight.add(ik);
    const reqVid = cueVideoId;
    const reqEpoch = cueEpoch;
    // Aligned mode (own-key engines only): ask for one line per cue so the
    // translation line turns over with the original instead of standing still
    // for the whole sentence. A single-cue group is already aligned by
    // definition, so it takes the plain path.
    const nCues = g.endIdx - g.startIdx + 1;
    const wantAligned = settings.engine === "byo" && nCues > 1;
    const request = wantAligned
      ? {
          type: "translateAligned",
          texts: cueList.slice(g.startIdx, g.endIdx + 1).map((c) => c.text),
          targetLang: transLang(),
          urgent: !!urgent,
          context: groupContext(gIdx)
        }
      : { type: "translate", text: g.text, targetLang: transLang(), urgent: !!urgent,
          context: groupContext(gIdx) };
    const sent = extCall(() => chrome.runtime.sendMessage(
      request,
      (resp) => {
        transInflight.delete(ik);
        if (chrome.runtime.lastError) { retryActiveGroup(gIdx, key, reqEpoch); return; }
        if (reqEpoch !== cueEpoch) return;          // loop restarted / re-config
        if (reqVid !== cueVideoId) return;          // navigated away
        // Aligned answer: one line per cue, cached per cue so the normal
        // per-cue render path serves it from here on.
        if (resp && resp.ok && resp.aligned && Array.isArray(resp.values) &&
            resp.values.length === nCues) {
          gtxNetFails = 0;
          for (let k = 0; k < nCues; k++) {
            transCache.set(cueVideoId + " " + (g.startIdx + k), resp.values[k]);
          }
          if (activeGroupIdx === gIdx && activeCueIdx >= g.startIdx &&
              activeCueIdx <= g.endIdx && cueList) {
            const orig = cueList[activeCueIdx].text;
            setTranslation(dedupeTrans(resp.values[activeCueIdx - g.startIdx], orig), orig);
            ttsCatchUp(gIdx);
          }
          return;
        }
        if (resp && resp.ok && resp.translated) {
          gtxNetFails = 0;
          // gtx echoing the whole sentence back (source language == target)
          // must not be painted next to the original: the group text differs
          // from the single cue on the original line, so the per-cue dedupe
          // can't catch it. Cache "" as an echo marker (a real gtx result is
          // never empty here) so the group is not re-requested; paints go
          // through the same-language rendering instead.
          const out = resp.translated.trim() === g.text.trim() ? "" : resp.translated;
          transCache.set(key, out);
          if (activeGroupIdx === gIdx && activeCueIdx >= 0 && cueList) {
            const orig = cueList[activeCueIdx].text;
            setTranslation(out === "" ? sameLangLine(orig) : out, orig);
            ttsCatchUp(gIdx);
          }
          return;
        }
        // failure: leave cache empty, re-requested when next active.
        if (resp && resp.netfail) {
          gtxNetFails++;
          maybeFallBackToTlang();
        } else if (resp && !resp.shed) {
          gtxNetFails = 0;           // a real HTTP answer: the endpoint is reachable
        }
        if (!resp || !EXPORT_FATAL.has(resp.code)) retryActiveGroup(gIdx, key, reqEpoch);
      }
    ));
    if (!sent) transInflight.delete(ik);   // nothing left; do not wait on a reply
  }

  function onCues(data) {
    if (data.videoId && data.videoId !== currentVideoId) return; // stale (videoId)
    if (typeof data.nonce === "number" && data.nonce !== configNonce) return; // stale (nonce)
    if (Array.isArray(data.cues) && data.cues.length) { noSubsSeen = false; hideNotice(); }
    if (maybeAutoPair(data)) return;      // the new pair re-captures the cues
    // The reader asked for the picture even where there is a track.
    if (ocrForced()) { if (!pollTimer) enterFallback(); return; }
    nocuesFallback = false;
    stopFallback();                 // cue mode wins; stop scraping
    blankRecoveries = 0;            // recovery worked (or was never needed):
    blankNextAt = 0;                // the paced budget refills on real cues
    // The viewer's rate, before any line has asked for anything: the sampler
    // below runs on the cue tick, and the first line can be sized before the
    // first tick. (Not separately provable in the rig: the tick lands inside
    // the same 250ms, so removing this line stays green. It is kept for the
    // window it closes, not for a test it passes: 采样器根修-方案 §二 bug 2.)
    if (!ttsUserBase) {
      const v0 = getVideo();
      const live0 = v0 && v0.playbackRate;
      if (live0 > 0) ttsUserBase = live0;
    }
    // Why the translation leg is missing, when it is. A 429 feeds the worker's
    // cross-video gate; a track that DID bring its translation clears it.
    cueTlangStatus = Number(data.tlangStatus) || 0;
    if (cueTlangStatus === 429) {
      tlangGated = true;
      tlangGateEra++;
      extCall(() => chrome.runtime.sendMessage({ type: "tlangLimited" }, () => {
        if (chrome.runtime.lastError) { /* worker asleep: the flag still holds here */ }
      }));
    } else if (data.aligned === true && tlangGated) {
      // Lazy on this side too: a healthy aligned track normally has nothing to
      // clear, and reporting anyway would break the zero-worker-calls run the
      // aligned path is pinned to. The one aligned track that arrives while
      // this tab believes the gate holds IS the expiry probe succeeding: that
      // is the moment the worker must hear about.
      tlangGated = false;
      extCall(() => chrome.runtime.sendMessage({ type: "tlangCleared" }, () => {
        if (chrome.runtime.lastError) { /* ignore */ }
      }));
    }

    // cues arrive in json3 EVENT ORDER, with the aligned translation already
    // paired onto each cue as cue.trans (done in inject.js BEFORE any sort).
    // We sort the SINGLE cue array here; because the translation rides on the
    // cue, sorting can never desync orig vs translation.
    cueList = Array.isArray(data.cues) ? data.cues.slice() : [];
    cueList.sort((a, b) => a.start - b.start);
    computeCueEnds(cueList);

    cueAligned = data.aligned;
    // Keep tcueList only for the misaligned timestamp-match fallback. When
    // aligned, cue.trans is authoritative and tcueList is unused.
    tcueList = (cueAligned === false && Array.isArray(data.tcues))
      ? data.tcues.slice().sort((a, b) => a.start - b.start)
      : null;
    cueVideoId = data.videoId || currentVideoId;
    cueTrackKind = data.trackKind === "asr" ? "asr"
                 : data.trackKind ? "manual" : "";
    if (cueTrackKind === "asr") for (const c of cueList) c.text = cleanAsrText(c.text);
    // Answers computed for a target the reader has since changed away from are
    // not answers. A capture in flight when the language changed carries a
    // sameLang verdict about the OLD target and aligned translations in the OLD
    // language; the popup then says "this video needs no translation" over a
    // target that plainly does (reported on a real machine 2026-09-10, after
    // switching target away and back). The cues themselves are still the source
    // track, so keep them and drop only what was decided for the wrong target:
    // the fresh capture the language change already asked for will replace it.
    const forOurTarget = !data.forLang || data.forLang === settings.targetLang ||
      (!!settings.learnLang && data.forLang === settings.learnLang);
    cueSameLang = !!data.sameLang && forOurTarget;
    cueTransLang = forOurTarget && data.forLang ? data.forLang : "";
    if (overlay) styleOverlay();     // the learning line may have changed sides
    if (!forOurTarget) {
      cueAligned = null;                       // its trans are in the old language
      tcueList = null;
      for (const c of cueList) if (c) c.trans = "";
      ttsTraceAdd({ k: "stale", why: "lang", was: String(data.forLang || ""),
        now: String(settings.targetLang || "") });
    }

    if (!cueList.length) { onNoCues(data); return; }
    // A different TRACK on the same video (user switched the CC language, or
    // the auto-dub mismatch fix changed tracks) must not read the previous
    // track's cached translations: the group/cue cache keys collide while the
    // text they were translated from is gone. Adopt the id only on a NON-EMPTY
    // cue set (an empty post falls to nocues above and must not swallow the
    // clear that the retry will need); in-flight callbacks from the old track
    // are dropped by the cueEpoch bump in startCueLoop below: this whole
    // function is synchronous, so none can interleave before that.
    if (data.trackId && data.trackId !== cueTrackId) {
      if (cueTrackId) { transCache.clear(); transInflight.clear(); ttsStop(); }
      // The summary panel's source text goes with the track. Only HERE, on a
      // real track change: a page load delivers the same track more than
      // once, and a hand-rolled videoId compare closed the confirm between
      // opening it and pressing start (measured live).
      if (cueTrackId && (sumEl || txEl)) sumClose();
      // Not the guard: the key check in openSummary already makes a summary
      // of the old track unreachable (its track no longer matches). This is
      // so the text of a track nobody is watching stops being held in memory.
      // Mutation-tested: removing it keeps every assertion green, which is
      // exactly what "redundant on purpose" looks like.
      if (cueTrackId) sumForget();
      cueTrackId = data.trackId;
      paintLineLangs();          // a new track can be a new language
    }
    // Track-level echo detection: an aligned "translation" that repeats the
    // original on every cue means the track already speaks the target language
    // in a way the URL lang check could not prove (e.g. a bare "zh" track whose
    // script happens to match a zh-Hans target: we must REQUEST the tlang
    // because it might have been a Hans<->Hant conversion, but when it comes
    // back as a pure echo, render it as the same-language case).
    if (!cueSameLang && cueAligned === true &&
        cueList.some((c) => c.trans) &&
        cueList.every((c) => !c.trans || c.trans.trim() === (c.text || "").trim())) {
      cueSameLang = true;
    }
    if (settings.enabled) maybeThirdLangNotice();
    // Sentence groups exist ONLY when there is no tlang data at all (gtx engine,
    // auto on an ASR track, or a failed tlang fetch). aligned true/false means
    // the tlang paths render: groups stay dormant (null). A same-language
    // track never translates at all, so it never needs groups either.
    if (cueAligned == null && !cueSameLang) buildSentenceGroups(cueList);
    else { sentGroups = null; cueToGroup = null; }
    // The voice's own grouping, for the case above: YouTube's translation on a
    // scrolling ASR track. Same sentence detection, different consumer: only
    // the read-aloud path ever looks at it.
    if (cueAligned != null && !cueSameLang && cueTrackKind === "asr") {
      const built = computeSentenceGroups(cueList);
      speechSpans = built.groups;
      cueToSpan = built.cueToGroup;
      const shown = computeSentenceGroups(cueList, DISPLAY_SPAN);
      displaySpans = shown.groups;
      cueToDisplaySpan = shown.cueToGroup;
    } else { speechSpans = null; cueToSpan = null; displaySpans = null; cueToDisplaySpan = null; }
    startCueLoop();
    {
      const vNow = getVideo();
      const tNow = vNow ? vNow.currentTime * 1000 : 0;
      const startAt = Math.max(0, activeCueIdxAt(tNow));
      prefetchNative(startAt);
      prefetchFrom(startAt);
    }
    if (txEl) txBuild();               // the open transcript follows the new lines
  }

  // =========================================================================
  // FALLBACK MODE (v1 rendered-scrape)
  // =========================================================================
  // Scrape and picture modes have no track to look back in: the lines they
  // translated are the context, kept for the video they came from.
  const fbHistory = [];
  function fbContext(text, tl) {
    if (settings.engine !== "byo") return undefined;
    const vid = currentVideoId || location.href;
    // Same video AND same target language: after a language switch the old
    // lines' translations are in the wrong language for the prompt.
    const out = fbHistory.filter((h) => h.vid === vid && h.tl === tl && h.s !== text &&
                                        Date.now() - h.at < 60000)
      .slice(-CTX_LINES).map((h) => ({ s: h.s, t: h.t }));
    return out.length ? out : undefined;
  }
  function fbRemember(s, t, tl) {
    const vid = currentVideoId || location.href;
    const had = fbHistory.find((h) => h.vid === vid && h.tl === tl && h.s === s);
    if (had) { had.t = t; had.at = Date.now(); return; }
    fbHistory.push({ vid, tl, s, t, at: Date.now() });
    // Two languages can be on screen, so the last few of each.
    if (fbHistory.length > CTX_LINES * 2) fbHistory.shift();
  }
  // How long a line read off the screen must stand still before it is sent.
  // YouTube's automatic captions grow word by word; every other player draws
  // its line whole, and waiting there only made the translation late. The line
  // is read once more before it goes, in case it was caught half drawn.
  const SETTLE_WHOLE_MS = 35;
  function settleMs() { return SITE.id === "youtube" ? DEBOUNCE_MS : SETTLE_WHOLE_MS; }
  function scheduleTranslate(text, delay, targetLang, again) {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      if (text !== lastSource) return;        // caption already moved on
      if (again && readNativeCaption() !== text) { fallbackTick(); return; }
      if (text === lastTransSource) {
        if (pairHoldOrig === text) flushPairHold(false);
        return;   // identical text already shown
      }
      const token = ++lastReqToken;
      const tl = targetLang || transLang();
      // A slow answer: the last line's translation does not stand under this
      // line while it is awaited.
      let answered = false;
      setTimeout(() => {
        if (!answered && token === lastReqToken && text === lastSource) setTranslation("…", "");
      }, 350);
      extCall(() => chrome.runtime.sendMessage(
        // urgent: this is the line on screen, not a look-ahead.
        { type: "translate", text, targetLang: tl, urgent: true, context: fbContext(text, tl) },
        (resp) => {
          answered = true;
          if (chrome.runtime.lastError) return;
          if (token !== lastReqToken) return;
          if (text !== lastSource) return;
          if (resp && resp.ok && resp.translated) {
            fbRemember(text, resp.translated, tl);
            // scrape mode never knows the track language, so the identical-
            // output dedupe is the only same-language guard on this path
            setTranslation(dedupeTrans(resp.translated, text), text);
          } else {
            // No answer: neither a "…" left for good nor the line before's
            // translation standing under this one.
            if (pairHoldOrig === text) flushPairHold(false);
            setTranslation("", "");
          }
        }
      ));
    }, delay == null ? settleMs() : delay);
  }

  // ---- the language of the lines on screen --------------------------------------
  // HBO Max and the other sites without a subtitle file say nowhere here which
  // subtitle track is on, and it decides everything: subtitles in the reader's
  // own language are translated into the one being learned (translated into
  // "their" language they came back unchanged, a single line, Mario's HBO Max
  // report), and subtitles in a third one get both. So the lines are asked:
  // first the writing system, then, where languages share it, the browser's
  // detector, on one line if it is sure and on the last few together if not.
  function resetSeenLang() {
    seenLang = seenScript = seenVote = "";
    seenRecent = [];
  }
  // Languages the detector mixes up on a few words: the one the reader uses wins.
  const SEEN_KIN = [["no", "da"], ["hr", "sr", "bs"], ["id", "ms"], ["es", "gl"], ["cs", "sk"]];
  function seenCode(code) {
    const T = globalThis.__dsSubText, b = T.langBase(code);
    if (!b || b === "und") return "";
    const pair = [settings.learnLang, settings.targetLang].filter(Boolean);
    if (pair.some((l) => T.isLangOf(l, b))) return b;
    const kin = SEEN_KIN.find((k) => k.indexOf(b) >= 0);
    const mine = kin && pair.find((l) => kin.indexOf(T.langBase(l)) >= 0);
    return mine ? T.langBase(mine) : b;
  }
  // One more line says "this language". A first answer counts at once, and so
  // does a change of writing system; from one language to another in the same
  // letters it takes two lines in a row, so a line of a song does not turn the
  // whole screen around.
  function voteLang(code, strong) {
    if (code === seenLang) { seenVote = ""; return; }
    if (seenLang && seenLang !== "und" && !strong && seenVote !== code) { seenVote = code; return; }
    seenVote = "";
    seenLang = code;
  }
  function detectLang(text, cb) {
    try {
      chrome.i18n.detectLanguage(text, (r) => {
        void chrome.runtime.lastError;
        const top = r && r.languages && r.languages[0];
        cb(top && top.language ? { code: top.language, sure: !!r.isReliable && top.percentage >= 70 } : null);
      });
    } catch (_e) { cb(null); }
  }
  // Reads the line's language, then calls done(). Same tick when the letters
  // alone decide it.
  function readLineLang(text, done) {
    const T = globalThis.__dsSubText, w = T.writingOf(text);
    if (!w) { done(); return; }                    // digits, a music note: says nothing
    const long = w.letters >= (/^(han|kana|hang)$/.test(w.script) ? 4 : 8);
    const other = !!seenScript && w.script !== seenScript;
    // A name or an "OK" in other letters is not a change of subtitles.
    if (other && !long) { done(); return; }
    if (other) seenRecent = [];
    const pair = [settings.learnLang, settings.targetLang].filter(Boolean);
    if (w.langs.length === 1) {
      let code = w.langs[0];
      if (code === "zh") {
        // Han characters alone: Chinese, unless this is a Japanese or a
        // Cantonese track (or may be one: the reader has it and not Chinese).
        const mine = (l) => pair.some((p) => T.isLangOf(p, l));
        if (T.isLangOf(seenLang, "ja") || (!seenLang && mine("ja") && !mine("zh") && !mine("yue"))) { done(); return; }
        code = mine("yue") && !mine("zh") ? "yue"
          : /[們這個說來對時會為與國學後見話]/.test(text) ? "zh-Hant" : /^zh/.test(seenLang) ? seenLang : "zh-Hans";
      }
      seenScript = w.script;
      voteLang(code, other || T.isLangOf(code, seenLang));
      done();
      return;
    }
    if (seenRecent.indexOf(text) < 0) seenRecent.push(text);
    if (seenRecent.length > 4) seenRecent.shift();
    const fits = (code) => !!code && T.writtenIn(code, w.script);
    const settle = (code, sure) => {
      if (code && (sure || !seenLang || seenLang === "und")) { seenScript = w.script; voteLang(code, other); }
      else if (!code && (other || !seenLang) && !pair.some((l) => T.writtenIn(l, w.script))) {
        // Which language is still open, but not one of the reader's two.
        seenScript = w.script;
        voteLang("und", true);
      }
      done();
    };
    detectLang(text, (one) => {
      const c1 = one && seenCode(one.code);
      if (one && one.sure && w.letters >= 12 && fits(c1)) { settle(c1, true); return; }
      detectLang(seenRecent.join("\n"), (few) => {
        const c2 = few && seenCode(few.code);
        if (few && few.sure && seenRecent.join("").length >= 24 && fits(c2)) { settle(c2, true); return; }
        // Not sure, but it names one of the reader's own two: good enough to start with.
        const guess = [c1, c2].find((c) => fits(c) && pair.some((l) => T.isLangOf(l, c)));
        settle(guess || "", false);
      });
    });
  }
  // Which language the second line goes into, from what the lines say, and the
  // two lines' order and looks with it.
  function applySeenLang(fromPicture) {
    if (!pollTimer) return;
    // The built-in picture reader is told its language: ocrTransLang.
    const own = fromPicture && settings.ocrEngine !== "ai" ? "" : seenLang;
    const next = own ? effTransLang(own) : "";
    if (next !== cueTransLang) {
      cueTransLang = next;
      if (overlay) styleOverlay();
    } else paintLineLangs();
    // Neither of the pair's languages, but which one is not clear yet: a few
    // more lines usually say, and the notice can then name it.
    if (settings.enabled && own && (own !== "und" || seenRecent.length >= 4)) maybeThirdLangNotice();
  }


  // =========================================================================
  // SUBTITLES IN THE PICTURE (OCR)
  // =========================================================================
  // Burned-in subtitles have no track and no text layer: ocr.js reads them
  // from the video frame (only the read area of it, never the page) and its
  // text takes the place of the site's own layer in scrape mode below. Not
  // on Netflix, Prime Video or Disney+: their picture is protected (drawn
  // black) and their subtitles are always text.
  function ocrSiteOk() {
    return !!globalThis.DS_OCR && SITE.pictureReadable !== false && SITE.id !== "netflix";
  }
  function ocrOnHere() { return ocrSiteOk() && !!(settings.ocrSites || {})[SITE.id]; }
  function ocrForced() { return ocrOnHere() && !!settings.ocrPrefer && !fileActive(); }
  function ocrSupplying() { return !!(ocr && ocr.running && pollTimer && (ocrForced() || Date.now() - domCaptionAt > 3000)); }
  function ocrLangNow() {
    const L = globalThis.DS_OCR;
    if (settings.ocrLang && settings.ocrLang !== "auto") return settings.ocrLang;
    return L.tessLang(settings.learnLang) || L.tessLang(settings.targetLang) || "eng";
  }
  // An upright video (reels, shorts) has its lines higher up, clear of the
  // buttons and the caption the app lays over the bottom. It keeps an area of
  // its own: one set on a wide video of the same site would miss them.
  function ocrUpright() {
    const v = getVideo();
    return !!v && v.videoHeight > v.videoWidth * 1.2;
  }
  function ocrAreaKey() { return SITE.id + (ocrUpright() ? ":up" : ""); }
  function ocrAreaDefault() { return ocrUpright() ? DS_OCR.UPRIGHT_AREA : DS_OCR.DEFAULT_AREA; }
  function ocrArea() {
    return DS_OCR.cleanArea((settings.ocrAreas || {})[ocrAreaKey()] || ocrAreaDefault());
  }

  let ocrState = "", ocrLoadTimer = 0, blockedTold = false;
  function ocrNotice(state, info) {
    ocrState = state;
    clearTimeout(ocrLoadTimer);
    if (!settings.enabled) return;
    const lang = (info && info.lang) || "";
    if (state === "loading") {
      // Said only when it takes a moment: a model already downloaded is
      // ready in well under a second, and a notice that flashes is noise.
      ocrLoadTimer = setTimeout(() => {
        if (ocrState !== "loading") return;
        showNotice(ct("ocrLoading", "Getting the picture reader ready (a one-time download of about 2 MB per language)."), false, 20000);
        if (noticeEl) noticeEl.dataset.ocr = lang || "1";
      }, 700);
      return;
    } else if (state === "ready") {
      if (noticeEl && noticeEl.dataset.ocr) hideNotice();
    } else if (state === "blocked") {
      if (SITE.feed && blockedTold) return;      // not on every video of a feed
      blockedTold = true;
      showNotice(ct("ocrBlocked", "This site does not allow its picture to be read."), false, 15000);
    } else if (state === "black") {
      showNotice(ct("ocrBlack", "This video's picture is protected and cannot be read."), false, 15000);
    } else if (state === "nolang") {
      showNotice(ct("ocrNoLang", "The built-in reader cannot read this language. Pick the subtitle language in Options."), false, 15000);
    } else if (state === "error") {
      const code = (info && info.code) || "";
      const text = code === "aiNoVision"
        ? ct("ocrAiNoVision", "Your AI model cannot read images. Pick one that can, or the built-in reader.")
        : /noKey|noModel|noProvider|auth|http|badBaseUrl|refused/i.test(code)
          ? ct("ocrAiSetup", "The AI reader needs a provider, key and model in Options.")
          : ct("ocrFailed", "Could not read the subtitles in the picture. Check your connection.");
      showNotice(text, false, 15000);
    }
    if (noticeEl && state !== "ready") noticeEl.dataset.ocr = lang || "1";
  }

  function ocrMake() {
    if (ocr || !globalThis.DS_OCR) return ocr;
    ocr = DS_OCR.create({
      // While the site's own layer has text, the picture is not needed.
      getVideo: () => (!ocrForced() && Date.now() - domCaptionAt < 3000 ? null : getVideo()),
      area: ocrArea,
      lang: ocrLangNow,
      engine: () => (settings.ocrEngine === "ai" ? "ai" : "local"),
      send: (msg) => new Promise((resolve) => {
        if (!extCall(() => chrome.runtime.sendMessage(msg, (r) => {
          void chrome.runtime.lastError;
          resolve(r || null);
        }))) resolve(null);
      }),
      onText: () => { if (pollTimer) fallbackTick(); },
      onState: ocrNotice,
    });
    return ocr;
  }
  // Running exactly while scrape mode runs on a site where it is on.
  function ocrSync() {
    const want = !!pollTimer && settings.enabled && ocrOnHere() && !orphaned;
    if (want) { ocrMake(); if (ocr && !ocr.running) ocr.start(); }
    else if (ocr && ocr.running) ocr.stop();
  }
  // No track and nothing in the site's layer after a while of playing: if
  // the subtitles are part of the picture, say that they can be read. Once
  // per video, and never where the picture is protected.
  const FEED_OFFERS = 2;
  let feedOffered = false;
  function armOcrOffer() {
    clearTimeout(ocrOfferTimer);
    if (!ocrSiteOk() || ocrOnHere() || feedOffered) return;
    const vid = currentVideoId;
    ocrOfferTimer = setTimeout(function check() {
      if (!pollTimer || vid !== currentVideoId || ocrOnHere() || ocrOffered.has(vid) || !settings.enabled) return;
      const v = getVideo();
      if (!v || v.paused || Date.now() - domCaptionAt < 8000 || noticeEl) { ocrOfferTimer = setTimeout(check, 3000); return; }
      ocrOffered.add(vid);
      // In a feed most videos have no subtitles of any kind. Offered on one
      // video per page, and not again after a couple of visits: the switch
      // stays in the menu.
      if (SITE.feed) {
        feedOffered = true;
        chrome.storage.local.get({ ocrFeedOffers: {} }, (got) => {
          const seen = Object.assign({}, got && got.ocrFeedOffers);
          if (chrome.runtime.lastError || (seen[SITE.id] || 0) >= FEED_OFFERS) return;
          if (vid !== currentVideoId || !pollTimer) { feedOffered = false; return; }
          seen[SITE.id] = (seen[SITE.id] || 0) + 1;
          chrome.storage.local.set({ ocrFeedOffers: seen });
          offerOcr();
        });
        return;
      }
      offerOcr();
    }, 6000);
  }
  function offerOcr() {
    showNotice(ct("ocrOffer", "No subtitle track. If the subtitles are in the picture, Subtwin can read them."), {
      label: ct("ocrOfferBtn", "Read them from the picture"),
      run: () => {
        const map = Object.assign({}, settings.ocrSites || {}, { [SITE.id]: true });
        settings.ocrSites = map;
        ocrSync();
        paintMenuRows();
        extCall(() => chrome.storage.sync.set({ ocrSites: map }));
      }
    }, 25000);
  }

  // Subtwin works from the site's own subtitles. No track came, and the
  // player has shown no subtitle text for a while of playing: most often the
  // subtitles are simply off in the player (Prime Video and Disney+ give us
  // nothing until they are on), or the video has none. Said once per video,
  // so the reader does not blame the translation service for an empty line.
  function armSubsNeeded() {
    clearTimeout(subsNeededTimer);
    if (SITE.feed) return;             // a feed has no such button, or no subtitles
    const vid = currentVideoId;
    subsNeededTimer = setTimeout(function check() {
      if (!pollTimer || vid !== currentVideoId || subsNeededSaid.has(vid) || !settings.enabled) return;
      if (fileActive() || ocrOnHere() || noSubsSeen || (cueList && cueList.length)) return;
      const v = getVideo();
      if (!v || v.paused || Date.now() - domCaptionAt < 10000) { subsNeededTimer = setTimeout(check, 3000); return; }
      subsNeededSaid.add(vid);
      showNotice(tsub("subsNeededNotice", [SITE_NAME],
        "No subtitles are showing. Subtwin works from the video's own subtitles: turn them on in the $1$ player (the subtitles or CC button). If this video has none, load your own subtitle file."),
      true, 20000);
    }, 6000);
  }

  // ---- the read area editor -------------------------------------------------
  // A frame over the picture itself (letterboxing taken off), with edges to
  // drag. Saved per site, as fractions of the frame.
  function videoBox(v) {
    const r = v.getBoundingClientRect();
    const vw = v.videoWidth || 16, vh = v.videoHeight || 9;
    const k = Math.min(r.width / vw, r.height / vh);
    const w = vw * k, h = vh * k;
    return { x: r.left + (r.width - w) / 2, y: r.top + (r.height - h) / 2, w, h };
  }
  let ocrAreaCleanup = null;
  function closeOcrArea() {
    if (ocrAreaCleanup) { try { ocrAreaCleanup(); } catch (_e) { /* ignore */ } ocrAreaCleanup = null; }
    if (ocrAreaEl) { try { ocrAreaEl.remove(); } catch (_e) { /* ignore */ } ocrAreaEl = null; }
  }
  function openOcrArea() {
    closeOcrArea();
    const player = getPlayer(), v = getVideo();
    if (!player || !v) return;
    const a = Object.assign({}, ocrArea());
    const el = document.createElement("div");
    el.className = "ytds-ocr-area";
    for (const ev of ["mousedown", "pointerdown", "click", "dblclick", "keydown"]) {
      el.addEventListener(ev, (e) => e.stopPropagation());
    }
    const frame = document.createElement("div");
    frame.className = "ytds-ocr-frame";
    el.appendChild(frame);
    const edges = {};
    for (const side of ["t", "b", "l", "r"]) {
      const h = document.createElement("div");
      h.className = "ytds-ocr-edge ytds-ocr-edge-" + side;
      frame.appendChild(h);
      edges[side] = h;
    }
    const bar = document.createElement("div");
    bar.className = "ytds-ocr-bar";
    const tip = document.createElement("span");
    tip.textContent = ct("ocrAreaTip", "Drag the edges around the subtitles. Only this part of the picture is read.");
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "ytds-notice-btn ytds-ocr-reset";
    reset.textContent = ct("ocrAreaReset", "Reset");
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "ytds-notice-btn ytds-ocr-reset";
    cancel.textContent = ct("exportConfirmBack", "Cancel");
    const done = document.createElement("button");
    done.type = "button";
    done.className = "ytds-notice-btn";
    done.textContent = ct("ocrAreaDone", "Done");
    bar.append(tip, reset, cancel, done);
    el.appendChild(bar);
    function place() {
      const pr = player.getBoundingClientRect(), b = videoBox(v);
      frame.style.left = (b.x - pr.left + a.l * b.w) + "px";
      frame.style.top = (b.y - pr.top + a.t * b.h) + "px";
      frame.style.width = ((a.r - a.l) * b.w) + "px";
      frame.style.height = ((a.b - a.t) * b.h) + "px";
      // The bar sits at the top, unless the box is up there too: then at the
      // bottom, so it never covers the top edge's handle.
      el.classList.toggle("ytds-ocr-bar-low", a.t < 0.3);
    }
    // Escape leaves without saving; the player resizing (fullscreen, a
    // window resize) moves the box with the picture.
    const onKey = (e) => {
      if (e.key !== "Escape" && e.key !== "Esc") return;
      e.stopPropagation();
      closeOcrArea();
    };
    window.addEventListener("keydown", onKey, true);
    let ro = null;
    try { ro = new ResizeObserver(() => place()); ro.observe(player); } catch (_e) { ro = null; }
    let dragEnd = null;
    ocrAreaCleanup = () => {
      window.removeEventListener("keydown", onKey, true);
      if (ro) ro.disconnect();
      if (dragEnd) dragEnd();
    };
    cancel.addEventListener("click", (e) => { e.preventDefault(); closeOcrArea(); });
    for (const side of Object.keys(edges)) {
      edges[side].addEventListener("pointerdown", (e) => {
        e.preventDefault();
        const b = videoBox(v);
        const move = (ev) => {
          const fx = Math.min(1, Math.max(0, (ev.clientX - b.x) / b.w));
          const fy = Math.min(1, Math.max(0, (ev.clientY - b.y) / b.h));
          if (side === "t") a.t = Math.min(fy, a.b - 0.05);
          if (side === "b") a.b = Math.max(fy, a.t + 0.05);
          if (side === "l") a.l = Math.min(fx, a.r - 0.1);
          if (side === "r") a.r = Math.max(fx, a.l + 0.1);
          place();
        };
        const up = () => {
          window.removeEventListener("pointermove", move, true);
          window.removeEventListener("pointerup", up, true);
          window.removeEventListener("pointercancel", up, true);
          dragEnd = null;
        };
        if (dragEnd) dragEnd();
        dragEnd = up;
        window.addEventListener("pointermove", move, true);
        window.addEventListener("pointerup", up, true);
        window.addEventListener("pointercancel", up, true);
      });
    }
    reset.addEventListener("click", (e) => {
      e.preventDefault();
      Object.assign(a, ocrAreaDefault());
      place();
    });
    done.addEventListener("click", (e) => {
      e.preventDefault();
      const map = Object.assign({}, settings.ocrAreas || {});
      map[ocrAreaKey()] = { t: +a.t.toFixed(3), b: +a.b.toFixed(3), l: +a.l.toFixed(3), r: +a.r.toFixed(3) };
      settings.ocrAreas = map;
      if (ocr) ocr.reset();
      extCall(() => chrome.storage.sync.set({ ocrAreas: map }));
      closeOcrArea();
    });
    player.appendChild(el);
    ocrAreaEl = el;
    place();
  }

  function ensureFallbackObserver() {
    const p = getPlayer();
    if (!p || p === fallbackObserved || typeof MutationObserver !== "function") return;
    if (fallbackObserver) { try { fallbackObserver.disconnect(); } catch (_e) { /* ignore */ } }
    fallbackObserved = p;
    fallbackObserver = new MutationObserver((muts) => {
      if (fallbackRaf || !pollTimer || orphaned) return;
      const relevant = muts.some((m) => {
        const t = m.target;
        return !(t && t.closest && t.closest("#ytds-overlay"));
      });
      if (!relevant) return;
      fallbackRaf = requestAnimationFrame(() => {
        fallbackRaf = 0;
        if (pollTimer && !orphaned) fallbackTick();
      });
    });
    try { fallbackObserver.observe(p, { childList: true, subtree: true, characterData: true }); }
    catch (_e) { fallbackObserver = null; fallbackObserved = null; }
  }
  function stopFallbackObserver() {
    if (fallbackRaf) { cancelAnimationFrame(fallbackRaf); fallbackRaf = 0; }
    if (fallbackObserver) { try { fallbackObserver.disconnect(); } catch (_e) { /* ignore */ } fallbackObserver = null; }
    fallbackObserved = null;
  }

  function fallbackTick() {
    if (!settings.enabled) return;
    ensureFallbackObserver();
    // The site's own subtitle layer first; the picture when it is empty, or
    // always when the reader asked for the picture even with a track.
    let text = ocrForced() ? "" : readNativeCaption();
    let fromOcr = false;
    if (text) domCaptionAt = Date.now();
    else if (ocr && ocr.running) { text = ocr.text(); fromOcr = true; }
    if (SITE.id === "prime" && text && !fromOcr && !primeDoubleSaid && SITE.nativeStillVisible) {
      if (SITE.nativeStillVisible()) {
        if (++primeVisHits >= 2) {
          primeDoubleSaid = true;
          showNotice(ct("primeDoubleNotice",
            "Prime Video's own subtitles are still visible behind Subtwin on this title. Open Prime Video's subtitle settings and set text/background opacity to transparent (0%) to avoid double subtitles."),
          false, 15000);
        }
      } else {
        primeVisHits = 0;
      }
    }
    fallbackPace(!!text);
    if (text === lastSource) return;
    lastSource = text;

    if (!text) {
      if (debounceTimer) clearTimeout(debounceTimer);
      clearPairHold();
      setOriginal("");
      setTranslation("", "");
      return;
    }

    // The built-in picture reader reads the language it was given; everything
    // else on screen says it itself. The answer is here within the same frame.
    if (fromOcr && settings.ocrEngine !== "ai") showScraped(text, true);
    else readLineLang(text, () => { if (text === lastSource && pollTimer) showScraped(text, fromOcr); });
  }
  function showScraped(text, fromOcr) {
    applySeenLang(fromOcr);
    if (fromOcr) {
      clearPairHold();
      setOriginal(text);
      // A line read from the picture has already settled (ocr.js reads only a
      // strip that held still), so the typing debounce below is pure delay
      // there. And the old translation must not sit under the new line.
      // "" as the source: this line is not translated yet, so the request below
      // must go out even if the same text was translated a moment ago.
      setTranslation("…", "");
      scheduleTranslate(text, 0, ocrTransLang());
    } else if (!thirdLangMode()) {
      // Briefly hold the scraped line so both lines appear together when the
      // translation arrives within PAIR_SYNC_MS.
      armPairHold(text);
      scheduleTranslate(text, settleMs(), "", true);
    } else {
      clearPairHold();
      setOriginal(text);
      scheduleTranslate(text, settleMs(), "", true);
    }
  }

  // The translation target for a line read from the picture. transLang() asks
  // the caption TRACK what language it is, and burned-in text has no track:
  // what it found was whatever a track on this page had left in cueTrackId
  // (the video's English auto-captions, say). That made the target the
  // learning language, so Chinese was "translated" into Chinese, the echo
  // guard blanked it, and the second line stayed empty. The built-in reader
  // knows the language it reads; for the AI reader it is what its lines say.
  function ocrTransLang() {
    let src = seenLang;
    if (settings.ocrEngine !== "ai" && globalThis.DS_OCR && globalThis.DS_OCR.langOfTess) {
      src = globalThis.DS_OCR.langOfTess(ocrLangNow());
    }
    return effTransLang(src);
  }

  // The on-screen scrape runs five times a second so a caption that appears is
  // picked up in the same breath. On a video that has NO caption track it finds
  // nothing, every tick, until the reader moves on: a querySelectorAll five
  // times a second for the length of a film, for an answer that is not coming.
  // So it backs off: after a sustained empty stretch it drops to one look a
  // second, and snaps straight back the moment there is text (the reader
  // turning CC on mid-video is exactly that moment). Backing off rather than
  // stopping is deliberate: stopping needs something to restart it, and the
  // thing that would have to notice is this loop.
  const FALLBACK_FAST_MS = 100;
  const FALLBACK_SLOW_MS = 1000;
  const FALLBACK_EMPTY_BEFORE_SLOW = 150;     // 15s of nothing at the fast rate
  let fallbackEmptyRun = 0;
  let fallbackEveryMs = FALLBACK_FAST_MS;
  function fallbackPace(hasText) {
    if (hasText) {
      fallbackEmptyRun = 0;
      if (fallbackEveryMs !== FALLBACK_FAST_MS && pollTimer) {
        fallbackEveryMs = FALLBACK_FAST_MS;
        clearInterval(pollTimer);
        pollTimer = setInterval(fallbackTick, fallbackEveryMs);
      }
      return;
    }
    if (fallbackEveryMs !== FALLBACK_FAST_MS) return;        // already slow
    if (++fallbackEmptyRun < FALLBACK_EMPTY_BEFORE_SLOW) return;
    if (!pollTimer) return;
    fallbackEveryMs = FALLBACK_SLOW_MS;
    clearInterval(pollTimer);
    pollTimer = setInterval(fallbackTick, fallbackEveryMs);
  }

  function startFallback() {
    if (pollTimer) return;
    ensureOverlay();
    fallbackEmptyRun = 0;
    fallbackEveryMs = FALLBACK_FAST_MS;
    pollTimer = setInterval(fallbackTick, fallbackEveryMs);
    ensureFallbackObserver();
    ocrSync();
    armSubsNeeded();
    armOcrOffer();
  }

  function stopFallback() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    stopFallbackObserver();
    clearPairHold();
    primeVisHits = 0;
    ocrSync();
    clearTimeout(ocrOfferTimer);
    clearTimeout(subsNeededTimer);
    fallbackEmptyRun = 0;
    fallbackEveryMs = FALLBACK_FAST_MS;
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    lastSource = "";
    lastTransSource = "";
  }

  function onNoCues(data) {
    if (data && data.videoId && data.videoId !== currentVideoId) return;
    if (data && typeof data.nonce === "number" && data.nonce !== configNonce) return;
    // The site's own answer lists no subtitles at all for this version (an
    // English dub on Crunchyroll): say so, and offer a file, instead of an
    // overlay that silently never fills.
    if (data && data.reason === "notracks" && settings.enabled) {
      noSubsSeen = true;
      showNotice(ct("noSubsNotice", "This version has no subtitles. Pick another audio or subtitle track, or load your own file."), true, 15000);
    }
    // inject.js only posts nocues after 6s with NO timedtext URL captured at
    // all. On a healthy player that never happens: it always fetches a track:
    // so this is the precise signature of the restored-tab case, and a much
    // better trigger than any wall-clock guess: a slow video still gets its
    // capture and posts cues instead. One shot per video; if CC was not already
    // pressed there is nothing to re-arm and we fall through as before.
    if (!rearmedForVideo && rearmCaptions()) {
      rearmedForVideo = true;
      return;                       // wait for the capture the toggle forces
    }
    enterFallback();
  }
  // Scrape mode: the site's own subtitle layer, or the picture.
  function enterFallback() {
    nocuesFallback = true;
    stopCueLoop();
    cueList = null;
    tcueList = null;
    sentGroups = null;
    cueToGroup = null;
    speechSpans = null;
    cueToSpan = null;
    displaySpans = null;
    cueToDisplaySpan = null;
    activeGroupIdx = -1;
    cueTrackKind = "";
    cueSameLang = false;
    cueTransLang = "";
    clearPendingTimer();
    if (settings.enabled) startFallback();
    applySeenLang(ocrSupplying());
    paintLineLangs();
  }

  // =========================================================================
  // EXPORT (SRT download)
  // =========================================================================
  // Triggered from the popup via chrome.tabs.sendMessage. We build an .srt from
  // the cue data and download it via a Blob + <a download> (no extra permission).

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return;
    // The popup's "load subtitle file": a file picker needs a press inside
    // the page, so the popup asks for a notice on the player with the button.
    if (msg.type === "subFilePrompt") {
      const ok = !!getPlayer() && isVideoPage();
      if (ok) showNotice(ct("subFilePromptText", "Choose the subtitle file for this video:"), true, 20000);
      sendResponse({ ok });
      return;
    }
    // popup's "try dragging" button: point at the grip for people who already
    // used up their first-run hints.
    if (msg.type === "flashHandle") {
      sendResponse({ ok: flashHandle(3600) });
      return;                                               // sync reply
    }
    // The popup's "summarize this video" button. It opens the SAME panel the
    // player menu's Summary row opens: deliberately not a second entry point
    // with its own idea of when summarising is possible: openSummary already
    // asks the worker what is configured and draws "you need your own service"
    // or the spend confirmation itself. Duplicating that predicate in the popup
    // is how a card ends up promising what the engine will not do.
    if (msg.type === "openSummary") {
      openSummary();
      sendResponse({ ok: true });
      return;                                               // sync reply
    }
    if (msg.type === "engineStatus") {
      // popup status line: which engine is ACTUALLY rendering this video (the
      // resolved outcome, not the setting: tlang can fail into gtx and auto
      // can fall back the other way).
      // The client-side path is shared by gtx and BYO, so which of the two is
      // rendering comes from the setting, not from the cue data.
      let engine = "";
      if (cueList && cueList.length) {
        if (cueAligned != null) engine = "tlang";
        else engine = settings.engine === "byo" ? "byo" : "gtx";
      }
      sendResponse({
        ok: true,
        engine,
        // Switched off for this site with the player button: the popup offers
        // the way back, since its own switch is on and says nothing of it.
        site: SITE.id,
        siteName: SITE_NAME,
        siteOff: !!(settings.siteOff || {})[SITE.id],
        provider: settings.engine === "byo" ? settings.byoProvider : "",
        same: !!(cueList && cueList.length && cueSameLang),
        track: cueTrackKind || "none",
        // Whether this page has a player at all. The popup shows its summary
        // button only here: on the home page or search results the panel has
        // nowhere to open, and a button that does nothing is worse than none.
        video: !!getPlayer(),
        // inject.js gave up waiting for a track (6 s, nothing captured, and
        // re-pressing CC did not help) and the on-screen fallback has found
        // no caption text either: the commonest support question, "no
        // subtitles at all", answered on the status line instead of by silence.
        noTrack: !!nocuesFallback && !lastSource && !(cueList && cueList.length),
        // The language of the original line, as the caption track declares it
        // (the same value the overlay's lang attribute carries). The popup's
        // font picker uses it to say which fonts cannot draw this line.
        lang: trackLang(),
        live: liveNow(),
        fellBack: gtxFellBack,
        // "gtx because YouTube's own translation is rate-limited": either
        // this track's own 429, or the cross-video gate steering new videos
        // clear. The popup says so instead of a bare "smart sentences".
        tlangLimited: cueTlangStatus === 429 || tlangGated,
        // The caption track is missing and the paced recovery (recoverIfBlank)
        // is working on it. The popup says so instead of standing silent over
        // a frozen overlay: the 2026-08-31 freeze was invisible end to end.
        trackWait: blankRecoveries > 0 && (!cueList || !cueList.length),
        // Read-aloud, for the popup's status line: is a line sounding right
        // now, and how this video went so far (skips answer "why the gaps").
        tts: settings.ttsEnabled ? {
          speaking: !!(ttsAudio && !ttsAudio.paused && !ttsAudio.ended) || !!localUtter,
          spoken: ttsSpoken,
          skipped: ttsSkipped,
          // The commonest reason those lines were skipped, so the status line
          // can say it instead of leaving a bare count to be read as a fault.
          skipWhy: (() => {
            let top = "", n = 0;
            for (const k of Object.keys(ttsSkipWhy)) {
              if (ttsSkipWhy[k] > n) { n = ttsSkipWhy[k]; top = k; }
            }
            return top;
          })(),
          // Nothing spoken at all is a configuration that cannot work, and
          // that needs words at the first failure. After a line has worked,
          // one bad line is a hiccup the counts already cover, but a second
          // in a row is the provider having stopped working mid-video, and
          // staying quiet about that reads as "no error, so no problem".
          err: (!ttsSpoken || ttsFailRun >= TTS_FAIL_RUN_LOUD) ? ttsErr : "",
          // The browser's voice is standing in for a voice service that failed.
          fallback: ttsLocalFallback,
          // The takeover trace (see ttsTraceAdd): which line was cut, by how
          // much, and what the sizing believed at the time. Cue indexes and
          // numbers only: reading a cut-tails report off a live video.
          cru: ttsCruising,
          uRate: ttsUserBase,
          asked: ttsAsked,
          debt: Math.round(ttsDebtMs),
          over: ttsOverran,
          jumps: ttsJumpCuts,
          trace: ttsTrace.slice(-30)
        } : null,
        // For the popup's diagnostic bundle. The popup cannot read tab.url
        // (no tabs/host permission: a deliberate non-permission, see the SRT
        // export notes), so the page names itself. Query params beyond v are
        // dropped: the video id is the diagnosis, playlists are not.
        href: SITE.canonicalHref()
      });
      return;                                               // sync reply
    }
    // What an own-key download would cost, so the popup can say it out loud
    // before spending anything.
    if (msg.type === "exportPlan") {
      planByoExport()
        .then(sendResponse)
        .catch(() => sendResponse({ ok: false, reason: "nocues" }));
      return true;                                          // async reply
    }
    // Polled by the popup while a download runs, and once when it opens, so a
    // popup that was closed mid-download re-attaches to the one in progress
    // instead of offering to start a second.
    if (msg.type === "exportStatus") {
      sendResponse({
        ok: true,
        running: !!exportRun,
        done: exportRun ? exportRun.done : 0,
        total: exportRun ? exportRun.total : 0,
        waitUntil: exportRun ? (exportRun.waitUntil || 0) : 0,
        result: exportRun ? null : exportLast
      });
      return;                                               // sync reply
    }
    if (msg.type === "exportCancel") {
      // The request already in flight cannot be recalled, but no further chunk
      // is sent and nothing is downloaded.
      if (exportRun) exportRun.cancel = true;
      sendResponse({ ok: true });
      return;                                               // sync reply
    }
    if (msg.type !== "exportSrt") return;                   // not ours: ignore
    handleExport(msg.variant, msg.byo)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, reason: "nocues" }));
    return true;                                            // async reply
  });

  // Ask inject.js for a COMPLETE bilingual cue set. inject reuses the captured
  // pot-bearing URL to fetch the whole-track translation, so the download is
  // complete even when the live overlay runs in gtx mode. Resolves with the
  // inject reply, or { ok:false } on timeout.
  function requestExportData(targetLang) {
    return new Promise((resolve) => {
      const exportId = ++exportSeq;
      const timer = setTimeout(() => {
        exportWaiters.delete(exportId);
        resolve({ ok: false });
      }, 9000);
      exportWaiters.set(exportId, { resolve, timer });
      try {
        window.postMessage(
          { source: "ytds-content", type: "export-request", targetLang, exportId },
          location.origin
        );
      } catch (_e) {
        clearTimeout(timer);
        exportWaiters.delete(exportId);
        resolve({ ok: false });
      }
    });
  }

  function resolveExportData(d) {
    const w = exportWaiters.get(d.exportId);
    if (!w) return;
    clearTimeout(w.timer);
    exportWaiters.delete(d.exportId);
    w.resolve(d);
  }

  // ms -> "HH:MM:SS,mmm"
  function srtTime(ms) {
    let n = Math.round(Number(ms));
    if (!isFinite(n) || n < 0) n = 0;
    const h = Math.floor(n / 3600000);
    const m = Math.floor((n % 3600000) / 60000);
    const s = Math.floor((n % 60000) / 1000);
    const ms3 = n % 1000;
    const p = (v, w) => String(v).padStart(w, "0");
    return p(h, 2) + ":" + p(m, 2) + ":" + p(s, 2) + "," + p(ms3, 3);
  }

  // A file is one translated line per cue: that is what both lanes write and
  // what a player expects. So the stranded mark (see isStrandedMark) has no
  // line of its own to be: give it back to the sentence it closes and leave
  // this cue its original text alone, rather than writing an entry whose whole
  // translation is "。". Deliberately NOT done here: painting the sentence
  // across a scrolling track's fragments the way the overlay does. The overlay
  // is a live reading aid and can hold a line still; the own-key lane writes
  // one line per cue, and a file where three consecutive entries repeat the
  // same sentence would not match it.
  function exportTrans(cues) {
    const out = cues.map((c) => Object.assign({}, c));
    for (let i = 0; i < out.length; i++) {
      const tr = (out[i].trans || "").trim();
      if (!isStrandedMark(tr, out[i].text)) continue;
      const prev = i > 0 ? out[i - 1] : null;
      if (prev && (prev.trans || "").trim()) prev.trans = (prev.trans || "").trim() + tr;
      out[i].trans = "";
    }
    return out;
  }

  // Build SRT text from start-sorted cues (ends computed). Returns {text,count}.
  // "orig" | "trans" | "bi"; bilingual line order follows the user's order pref.
  function buildSrt(cues, variant) {
    if (variant !== "orig") cues = exportTrans(cues);
    const out = [];
    let n = 0;
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      let body;
      if (variant === "orig") {
        body = (c.text || "").trim();
      } else if (variant === "trans") {
        body = (c.trans || "").trim();
      } else {
        const o = (c.text || "").trim();
        const tr = (c.trans || "").trim();
        if (tr && tr === o) {
          body = o;               // same-language echo: don't write the line twice
        } else {
          const top = settings.order === "trans-top" ? tr : o;
          const bottom = settings.order === "trans-top" ? o : tr;
          body = [top, bottom].filter(Boolean).join("\n");
        }
      }
      if (!body) continue;
      n++;
      let end = (c.end != null)
        ? c.end
        : c.start + (c.dur > 0 ? c.dur : ZERO_DUR_FLOOR_MS);
      // Trim overlap: auto-generated (ASR) tracks use rolling cues whose windows
      // overlap the next one, so a strict player would show two lines at once.
      // Clamp each end to the next cue's start. Manual tracks don't overlap, so
      // this leaves them untouched. (cues is start-sorted; the next array item is
      // the right boundary even if it was skipped above for an empty body.)
      const next = cues[i + 1];
      if (next && next.start > c.start && end > next.start) end = next.start;
      out.push(String(n), srtTime(c.start) + " --> " + srtTime(end), body, "");
    }
    return { text: out.join("\n"), count: n };
  }

  function videoTitle() { return SITE.videoTitle(); }

  // The translation line's language is the one on screen (transLang): the
  // learning language under a track in another language, the reader's own
  // under a track in the learning language. The export translated into the
  // reader's own language every time, so the file did not match the screen.
  function srtFilename(variant) {
    const vid = cueVideoId || currentVideoId || "";
    let title = videoTitle() || vid || SITE.id;
    title = title.replace(/[\\/:*?"<>|\n\r\t]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 80);
    const tag = variant === "orig" ? "orig"
              : variant === "trans" ? transLang()
              : transLang() + "+orig";
    return title + (vid ? " [" + vid + "]" : "") + "." + tag + ".srt";
  }

  function triggerDownload(text, filename) {
    try {
      // Prepend a BOM so editors/players detect UTF-8 (matters for CJK text).
      const blob = new Blob(["\ufeff" + text], { type: "application/x-subrip;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { try { URL.revokeObjectURL(url); a.remove(); } catch (_e) { /* ignore */ } }, 2000);
      return true;
    } catch (_e) {
      return false;
    }
  }

  // When orig/tlang counts differ, fill each cue's translation by nearest
  // timestamp (same tolerance as the live misaligned path).
  function fillTransByTimestamp(cues, tcues) {
    if (!tcues || !tcues.length) return;
    for (const c of cues) {
      let best = null, bd = Infinity;
      for (const tc of tcues) {
        const d = Math.abs(tc.start - c.start);
        if (d < bd) { bd = d; best = tc; }
      }
      if (best && bd <= 1200 && best.text) c.trans = best.text;
    }
  }

  // =========================================================================
  // EXPORT WITH THE OWN-KEY ENGINE
  // =========================================================================
  // Playback only ever sends the sentences actually watched. A download is the
  // opposite: the whole track, at once, on the user's own key, so it is opt-in
  // per download, it says what it will cost before it starts, and it can be
  // stopped. YouTube's whole-track translation is fetched first regardless and
  // kept underneath as the fallback layer: a chunk the provider fails on leaves
  // those cues with YouTube's line instead of a hole.
  // Measured against real models on a real 20-minute ASR track (see
  // tests/export-live.js): line fidelity, not context length, is what breaks
  // first. qwen-flash (one of the recommended presets) returns 32/35 and
  // 40/50 labels but is clean at 24; deepseek-v4-flash holds 35 and slips at
  // 50. It is a size wall, not a protocol one: the same models fail the same
  // way with the live flat numbering. So the cap is set below the weakest
  // verified preset rather than at the biggest request that fits, because a
  // dropped line costs a halving cascade (one 50-line chunk cost qwen-flash 17
  // requests and 35s) and every unverified provider is assumed no better.
  const EXPORT_MAX_LINES = 25;    // cues per request
  const EXPORT_MAX_CHARS = 4000;  // second cap: source characters per request
                                  // (only binds on tracks with very long cues)

  let exportRun = null;           // { total, done, cancel } while one is running
  let exportLast = null;          // last finished result, for a re-opened popup
  let exportPlan = null;          // { videoId, targetLang, cues, chunks, lines }

  // Translations already paid for during playback, keyed by start+text so they
  // survive the re-fetch of the track (the export cue array is a fresh parse).
  // transCache is cleared whenever the provider or model changes, so anything
  // still in it came from the engine now selected.
  function watchedTranslations() {
    const m = new Map();
    if (!cueList || !cueList.length) return m;
    const put = (c, v) => { if (c && v) m.set(c.start + "|" + c.text, v); };
    for (let i = 0; i < cueList.length; i++) {
      put(cueList[i], transCache.get(cueVideoId + " " + i));       // aligned mode
    }
    if (sentGroups) {
      for (let g = 0; g < sentGroups.length; g++) {
        // A one-cue sentence is cached under the group key and is, by
        // definition, already a per-cue translation.
        const grp = sentGroups[g];
        if (grp.startIdx === grp.endIdx) put(cueList[grp.startIdx], transCache.get(groupKey(g)));
      }
    }
    return m;
  }

  // Split the track into requests. A sentence is never split across two
  // requests, and a sentence whose cues are ALL already translated is dropped
  // entirely; a partly-translated one is re-sent whole, because a sentence with
  // a hole in it translates worse than it saves.
  function buildExportChunks(cues) {
    const built = computeSentenceGroups(cues);
    const known = watchedTranslations();
    const chunks = [];
    let cur = [], lines = 0, chars = 0;

    for (const g of built.groups) {
      const idxs = [];
      let allKnown = true;
      for (let i = g.startIdx; i <= g.endIdx; i++) {
        const hit = known.get(cues[i].start + "|" + cues[i].text);
        if (hit) cues[i].trans = hit; else allKnown = false;
        idxs.push(i);
      }
      if (allKnown) continue;
      const over = cur.length &&
        (lines + idxs.length > EXPORT_MAX_LINES ||
         chars + g.text.length > EXPORT_MAX_CHARS);
      if (over) { chunks.push(cur); cur = []; lines = 0; chars = 0; }
      cur.push(idxs);
      lines += idxs.length;
      chars += g.text.length;
    }
    if (cur.length) chunks.push(cur);
    return chunks;
  }

  // Fetch the complete track (original + YouTube's translation as the fallback
  // layer) and work out what the download would cost. Cached for the confirm
  // step that follows, so the track is fetched once per download, not twice.
  async function planByoExport() {
    if (settings.engine !== "byo") return { ok: false, reason: "notbyo" };
    if (cueSameLang) return { ok: false, reason: "same" };
    const cues = await exportCues();
    if (!cues || !cues.length) return { ok: false, reason: "nocues" };
    const chunks = buildExportChunks(cues);
    const lines = chunks.reduce((n, c) => n + c.reduce((k, g) => k + g.length, 0), 0);
    exportPlan = {
      videoId: cueVideoId || currentVideoId,
      targetLang: transLang(),
      cues, chunks, lines
    };
    return { ok: true, cues: cues.length, lines, requests: chunks.length };
  }

  function planIsFresh() {
    return !!exportPlan &&
      exportPlan.videoId === (cueVideoId || currentVideoId) &&
      exportPlan.targetLang === transLang();
  }

  function sendExportChunk(groups, context, targetLang) {
    return new Promise((resolve) => {
      const sent = extCall(() => chrome.runtime.sendMessage(
        { type: "exportTranslate", groups, targetLang, context },
        (resp) => {
          if (chrome.runtime.lastError) { resolve({ ok: false, code: "worker" }); return; }
          resolve(resp || { ok: false, code: "worker" });
        }
      ));
      if (!sent) resolve({ ok: false, code: "worker" });
    });
  }

  // Codes worth stopping the whole download for: every remaining chunk would
  // fail the same way, so asking the provider 30 more times is pure noise.
  // Anything that the next chunk cannot possibly do better. "quota" and
  // "forbidden" were missing: a wallet that is empty on chunk one is empty on
  // chunk thirty, and an account that may not call this model never may. So
  // was "badRequest": one typo in a model name used to spend the whole track.
  const EXPORT_FATAL = new Set(["auth", "forbidden", "noKey", "noPerm", "noProvider",
                                "noModel", "quota", "badRequest",
                                "badBaseUrl", "unsupportedTarget"]);

  async function runByoExport(variant) {
    if (!planIsFresh()) {
      const p = await planByoExport();
      if (!p.ok) return { ok: false, reason: p.reason || "nocues" };
    }
    const plan = exportPlan;
    const cues = plan.cues;
    const run = { total: plan.chunks.length, done: 0, cancel: false, waitUntil: 0 };
    exportRun = run;
    exportLast = null;

    let failed = 0, code = "";
    try {
      // The own-key lane keeps a rate-limit gate of its own (429s from the
      // provider). Firing thirty chunks into a shut door spends thirty tries to
      // learn what the worker already knows, and the popup meanwhile shows a
      // progress line that never moves, which reads as a hang. Wait it out
      // once, with the countdown the whole-track path already shows, and let
      // the stop button through. D88 left this half open because the rig could
      // not reach session storage; it can now.
      const askByoGate = () => new Promise((resolve) => {
        const sent = extCall(() => chrome.runtime.sendMessage({ type: "byoGate" },
          (resp) => resolve(chrome.runtime.lastError ? null : resp)));
        if (!sent) resolve(null);
      });
      const gate = await askByoGate();
      if (gate && gate.ok && gate.gated && gate.gateUntil > Date.now()) {
        let until = gate.gateUntil;
        let ticks = 0;
        run.waitUntil = until;
        // …and ask again every couple of seconds rather than sitting out the
        // first answer. That lane also carries the live translation of the
        // video, and its backoff is cleared by the first request that gets
        // through, so the door can open long before the number we were given,
        // and waiting out a stale number is waiting for nothing. `exportRun`
        // in the condition is the other half: a second download replaces this
        // run, and the one left behind must not wake up and start sending.
        while (Date.now() < until && !run.cancel && exportRun === run) {
          await new Promise((r) => setTimeout(r, 500));
          if (++ticks % 4) continue;
          const again = await askByoGate();
          if (!again || !again.ok) continue;      // asleep: keep the old number
          until = (again.gated && again.gateUntil > Date.now()) ? again.gateUntil : 0;
          run.waitUntil = until;
        }
        run.waitUntil = 0;
        if (run.cancel || exportRun !== run) {
          return finishExport(run, { ok: false, reason: "cancelled" });
        }
      }
      // Each chunk starts with the last sentences of the one before (and how
      // they came out), so a chunk boundary does not reset who is "you".
      let ctx;
      for (const chunk of plan.chunks) {
        // Replaced as well as cancelled: a run that is no longer the current
        // one has nobody waiting for its file, and every chunk it still sends
        // spends the reader's quota on a download they abandoned.
        if (run.cancel || exportRun !== run) {
          return finishExport(run, { ok: false, reason: "cancelled" });
        }
        const groups = chunk.map((idxs) => idxs.map((i) => cues[i].text));
        const resp = await sendExportChunk(groups, ctx, plan.targetLang);
        if (resp && resp.ok && Array.isArray(resp.values) && resp.values.length === chunk.length) {
          for (let g = 0; g < chunk.length; g++) {
            const row = resp.values[g] || [];
            chunk[g].forEach((i, k) => { if (row[k]) cues[i].trans = row[k]; });
          }
          ctx = groups.slice(-CTX_LINES).map((g, k, tail) => {
            const row = resp.values[groups.length - tail.length + k] || [];
            const t = joinParts(row.filter(Boolean));
            const s = joinParts(g);
            return t ? { s, t } : { s };
          });
        } else {
          ctx = groups.slice(-CTX_LINES).map((g) => ({ s: joinParts(g) }));
          failed++;
          code = (resp && resp.code) || "failed";
          // Falling back to YouTube's line for one chunk is a degraded file;
          // carrying on past a key/permission problem is 30 doomed requests.
          if (EXPORT_FATAL.has(code)) {
            return finishExport(run, { ok: false, reason: "byofail", code });
          }
        }
        run.done++;
      }
    } finally {
      if (exportRun === run) exportRun = null;
    }

    // Stop pressed while the last chunk was in flight: that request cannot be
    // recalled, but handing over the file anyway would ignore the button. The
    // loop's own check only covers a stop between chunks.
    if (run.cancel) return finishExport(run, { ok: false, reason: "cancelled" });

    // Every chunk failed and nothing was translated earlier: the download would
    // be YouTube's translation under a label that promises the user's engine.
    if (failed && failed === plan.chunks.length && !cues.some((c) => c.trans)) {
      return finishExport(run, { ok: false, reason: "byofail", code: code || "failed" });
    }
    if (!cues.some((c) => c.trans)) return finishExport(run, { ok: false, reason: "notrans" });

    const v = variant === "trans" ? "trans" : "bi";
    const built = buildSrt(cues, v);
    if (!built.count) return finishExport(run, { ok: false, reason: "notrans" });
    exportPlan = null;               // consumed: the next download re-plans
    return finishExport(run, 
      triggerDownload(built.text, srtFilename(v))
        ? { ok: true, count: built.count, variant: v, byo: true, failedChunks: failed, code }
        : { ok: false, reason: "notrans" }
    );
  }

  // Only the run that is still the current one may clear the slot and leave
  // its result: an older run finishing (cancelled, replaced) used to null out
  // the newer one mid-flight, and its "cancelled" replaced the newer result.
  function finishExport(run, result) {
    if (exportRun && exportRun !== run) return result;
    exportRun = null;
    exportLast = Object.assign({ ts: Date.now() }, result);
    return result;
  }

  // The complete track, translation included where YouTube has one. Shared by
  // both export paths.
  // Set when the last exportCues() could not get YouTube's translation because
  // the endpoint was rate limiting us: the difference between "this video has
  // no translation" and "come back in a minute".
  let exportTransLimited = false;

  async function exportCues() {
    // A subtitle file the reader loaded is the track on screen: export that,
    // not the site's own track.
    if (fileActive() && cueList && cueList.length) return cueList.map((c) => Object.assign({}, c));
    const data = await requestExportData(transLang());
    exportTransLimited = !!(data && data.transStatus === 429);
    // The export leg is allowed through the gate (someone is waiting for a
    // file), but what it LEARNS belongs to the gate like every other 429:
    // dropping this report was pure information loss: the next videos would
    // knock on a door the export had just found shut.
    if (exportTransLimited) {
      tlangGated = true;
      tlangGateEra++;
      extCall(() => chrome.runtime.sendMessage({ type: "tlangLimited" }, () => {
        if (chrome.runtime.lastError) { /* worker asleep: the flag still holds */ }
      }));
    }
    if (data && data.ok && Array.isArray(data.cues) && data.cues.length) {
      const cues = data.cues.slice().sort((a, b) => a.start - b.start);
      computeCueEnds(cues);
      if (data.aligned === false && Array.isArray(data.tcues)) {
        fillTransByTimestamp(cues, data.tcues.slice().sort((a, b) => a.start - b.start));
      }
      return cues;
    }
    return (cueList && cueList.length) ? cueList : null;
  }

  // Main export entry. Returns a serializable result for the popup:
  //   { ok:true, count, variant } | { ok:false, reason:"nocues"|"notrans" }
  async function handleExport(variant, useByo) {
    const v = (variant === "orig" || variant === "trans") ? variant : "bi";

    // ORIGINAL: the live cue list already holds the full original track.
    if (v === "orig") {
      if (!cueList || !cueList.length) return { ok: false, reason: "nocues" };
      const built = buildSrt(cueList, "orig");
      if (!built.count) return { ok: false, reason: "nocues" };
      return triggerDownload(built.text, srtFilename("orig"))
        ? { ok: true, count: built.count, variant: "orig" }
        : { ok: false, reason: "nocues" };
    }

    // OWN-KEY ENGINE: opt-in per download (the popup has already shown the
    // estimate and taken a confirmation), and pointless on a same-language
    // track: there is nothing to translate.
    if (useByo && settings.engine === "byo" && !cueSameLang) {
      return runByoExport(v);
    }

    // TRANSLATION / BILINGUAL.
    let cues = null;
    // Same-language track: the "translation" IS the original text. Export
    // offline from the live cue list (bilingual collapses to single lines in
    // buildSrt) instead of re-fetching a tlang echo that produceCues skipped.
    if (cueSameLang && cueList && cueList.length) {
      cues = cueList.map((c) => ({ ...c, trans: c.text }));
    }
    // Fast path: the live overlay already has a fully-aligned tlang translation.
    else if (cueAligned === true && cueList && cueList.length && cueList.some((c) => c.trans)) {
      cues = cueList;
    } else {
      // The whole-track fetch can sit behind YouTube's rate-limit gate for
      // minutes. This path now runs under a run object of its own: the popup
      // polls it for a countdown (waitUntil) and its stop button flips the
      // same cancel, and it WAITS the gate out instead of burning its tries
      // on a door the worker already knows is shut (the half of D83 that
      // stayed open). One fresh 429 buys one wait-and-retry; a second refusal
      // falls through to the ordinary "limited" answer instead of looping.
      const run = { total: 0, done: 0, cancel: false, waitUntil: 0 };
      exportRun = run;
      try {
        const queryGate = () => new Promise((resolve) => {
          const sent = extCall(() => chrome.runtime.sendMessage({ type: "tlangGate" },
            (resp) => resolve(chrome.runtime.lastError ? null : resp)));
          if (!sent) resolve(null);
        });
        const waitOut = async (until) => {
          run.waitUntil = until;
          // exportRun === run: same reason as the own-key path, a second
          // download replaces this one, and the run left waiting must not come
          // back to life when its number is up.
          while (Date.now() < until && !run.cancel && exportRun === run) {
            await new Promise((r) => setTimeout(r, 500));
          }
          run.waitUntil = 0;
          return !run.cancel && exportRun === run;
        };
        const g = await queryGate();
        if (g && g.gated && g.gateUntil > Date.now()) {
          if (!(await waitOut(g.gateUntil))) return { ok: false, reason: "cancelled" };
        }
        cues = await exportCues();
        if (run.cancel) return { ok: false, reason: "cancelled" };
        // Only when the gate ANSWERS: a silent worker means no countdown to
        // show and no honest length to wait, so the old immediate "limited"
        // stands rather than a blind half-minute.
        if (exportTransLimited && (!cues || !cues.some((c) => c.trans))) {
          const g2 = await queryGate();
          if (g2 && g2.ok) {
            const until = g2.gated && g2.gateUntil > Date.now()
              ? g2.gateUntil : Date.now() + 5000;
            if (!(await waitOut(until))) return { ok: false, reason: "cancelled" };
            cues = await exportCues();
          }
        }
      } finally {
        if (exportRun === run) exportRun = null;
      }
    }

    if (!cues || !cues.length) return { ok: false, reason: "nocues" };
    if (!cues.some((c) => c.trans)) {
      return { ok: false, reason: exportTransLimited ? "limited" : "notrans" };
    }

    const built = buildSrt(cues, v);
    if (!built.count) return { ok: false, reason: "notrans" };
    return triggerDownload(built.text, srtFilename(v))
      ? { ok: true, count: built.count, variant: v }
      : { ok: false, reason: "notrans" };
  }

  // ---- one-shot in-player notice (auto-dub caption mismatch) ---------------
  // inject.js posts "trackwarn" when a video's caption list holds only the ASR
  // of AI-dubbed audio tracks with no original-language track to switch to:
  // the overlay would pair a dub's captions with the original audio. Shown at
  // most once per video, auto-fades, never intercepts clicks.
  let warnedForVid = "";

  function showTrackWarn() {
    if (!settings.enabled || warnedForVid === currentVideoId) return;
    warnedForVid = currentVideoId;
    const player = getPlayer();
    if (!player) return;
    const el = document.createElement("div");
    el.className = "ytds-toast";
    el.setAttribute("role", "status");
    el.textContent = t("trackWarnDubOnly",
      "提示：此视频只有 AI 配音的自动字幕，没有原声语言的字幕轨，双语字幕可能和声音对不上。");
    player.appendChild(el);
    requestAnimationFrame(() => el.classList.add("ytds-toast-show"));
    setTimeout(() => {
      el.classList.remove("ytds-toast-show");
      setTimeout(() => { try { el.remove(); } catch (_e) { /* ignore */ } }, 400);
    }, 9000);
  }

  // =========================================================================
  // BRIDGE <- inject.js
  // =========================================================================
  function onInjectMessage(evt) {
    // Late cues from inject.js would restart the whole cue loop: a 120ms timer
    // ticking forever in a tab whose extension is gone.
    if (orphaned) return;
    // Only this page's own window and origin (never a frame, never a page
    // that navigated away under us).
    if (evt.source !== window || evt.origin !== location.origin) return;
    const d = evt.data;
    if (!d || d.source !== "ytds-inject") return;
    // Export replies are handled even when the overlay is disabled (they are a
    // direct response to a user-initiated download, not the live cue stream).
    if (d.type === "exportdata") { resolveExportData(d); return; }
    if (!settings.enabled) return;

    if (d.type === "ttsrate") {
      // Who owns the rate, from the only side that can tell. A report arrives
      // on every duck and every release (which is every line boundary) so a
      // viewer who reaches for the speed menu is noticed within one line even
      // in a dense stretch, where the old element-sampling was shut for the
      // whole passage because every line carried a fit.
      const base = Number(d.base) || 0;
      // …unless an advert is playing: its own rate (usually 1.0) is not the
      // reader's chosen speed, and the first line after the ad would be paced
      // from it. cueTick's sampler already skips adverts; this path did not.
      if (base > 0 && !isAdShowing()) ttsNoteUserBase(base);
      ttsHeld = Number(d.applied) || 0;
      return;
    }
    // A file of the reader's own outranks the site's track on this video.
    if ((d.type === "cues" || d.type === "nocues") && fileActive()) return;
    if (d.type === "live") { onLive(d); return; }
    if (d.type === "cues") onCues(d);
    else if (d.type === "nocues") onNoCues(d);
    else if (d.type === "trackwarn") {
      if (!d.videoId || d.videoId === currentVideoId) showTrackWarn();
    }
  }

  // Fold our engine setting into the 3-value protocol inject.js speaks.
  function injectMode() {
    if (settings.engine === "byo") return "gtx";        // "give me the original"
    // The rate-limit gate outranks the gtx->tlang fallback: three dead gtx
    // calls used to kick auto back onto tlang, straight into the very 429 the
    // gate exists to stop repeating. Explicit "tlang" chosen by hand is NOT
    // gated: the user named it, it knocks once per video, and a refusal
    // inside the window does not double it.
    if (settings.engine === "auto" && tlangGated) return "gtx";
    if (settings.engine === "auto" && gtxFellBack) return "tlang";
    return settings.engine;
  }

  // Ask the worker whether the gate still holds: LAZILY. A tab that has
  // never seen a 429 does not ask: the aligned-track path can play a whole
  // video without one worker call, and that silence is a pinned invariant
  // (the "silent" reload scenarios). The cost is one knock per fresh tab
  // while a gate holds elsewhere, which is exactly the probe the gate's
  // own expiry schedule allows, and the worker refuses to double inside the
  // window however many tabs knock. Expiry never flips the CURRENT video
  // back (the same no-mid-video rule as everywhere else): the answer only
  // steers the next sendConfig.
  let tlangGateEra = 0;          // a fresh 429 outranks any answer already in flight
  function refreshTlangGate() {
    if (!settings.enabled) return;
    if (!tlangGated) return;               // never limited here: nothing to refresh
    const era = tlangGateEra;
    extCall(() => chrome.runtime.sendMessage({ type: "tlangGate" }, (resp) => {
      if (chrome.runtime.lastError) return;
      // A slow answer from a cold worker can arrive AFTER this tab just met a
      // brand-new 429; "the window had expired" is then stale news and must
      // not un-gate what the refusal re-gated.
      if (era !== tlangGateEra) return;
      if (resp && resp.ok) tlangGated = !!resp.gated;
    }));
  }

  function sendConfig() {
    try {
      const nonce = ++configNonce;
      window.postMessage({
        source: "ytds-content",
        type: "config",
        targetLang: settings.targetLang,
        // inject resolves "auto" against the captured track's kind (asr/manual).
        // After a network-dead gtx this video runs plain tlang instead.
        // inject's protocol stays the 3-value one: "byo" means "don't fetch
        // YouTube's translation, hand me the original": exactly what "gtx"
        // asks for, so it maps onto it and inject.js needs no change.
        mode: injectMode(),
        learnLang: settings.learnLang || "",
        nonce
      }, location.origin);
    } catch (_e) { /* ignore */ }
  }

  // =========================================================================
  // STATE / TEARDOWN / SPA NAV
  // =========================================================================
  function teardownAll() {
    shadowDone = -1;
    shadowHold = -1;
    sumClose();                      // the panel is a surface like the overlay
    closeOcrArea();
    stopCueLoop();
    stopFallback();
    pendingOrig = null;              // held text belongs to the old video
    pendingTrans = null;
    removeOverlay();
    cueList = null;
    tcueList = null;
    cueAligned = null;
    cueVideoId = "";
    activeCueIdx = -1;
    sentGroups = null;
    cueToGroup = null;
    speechSpans = null;
    cueToSpan = null;
    displaySpans = null;
    cueToDisplaySpan = null;
    activeGroupIdx = -1;
    cueTrackKind = "";
    cueSameLang = false;
    cueTransLang = "";
    resetSeenLang();
    clearPendingTimer();
    clearPairHold();
    nocuesFallback = false;
    transInflight.clear();
    cueEpoch++;                       // invalidate any in-flight gtx callbacks
    ttsStop();                        // a spoken line belongs to the video it came from
  }

  // askCues false: a pure style/position change (every slider, drag, toggle
  // that is not a RECUE key). Re-sending the config there made every adapter
  // re-produce the whole track on each slider move (and twice when a RECUE
  // key did change, as that path sends its own).
  function applyStateToDom(askCues = true) {
    ensureToggleButton(10);            // keep the control-bar toggle present + in sync
    // A file of the reader's own still works over a broadcast.
    const idle = liveNow() && !fileActive();
    document.documentElement.classList.toggle("ytds-active", !!settings.enabled && !idle);
    if (!settings.enabled || idle) {
      teardownAll();
    } else {
      // ensure overlay exists; cue mode will fill it once cues arrive,
      // fallback fills it if we end up scraping.
      ensureOverlay();
      if (nocuesFallback) startFallback();
      if (askCues) sendConfig();
    }
  }

  function onNav() {
    if (orphaned) return;
    sumClose();                      // the summary belongs to the video being left

    // Whatever is still queued belongs to the video being left: we would throw
    // the answers away (cueEpoch), and on a run of shorts those requests are
    // what earns the rate limit that the NEXT one waits out.
    extCall(() => chrome.runtime.sendMessage({ type: "videoLeft" }, () => {
      if (chrome.runtime.lastError) return;   // worker asleep: nothing queued anyway
    }));
    currentVideoId = videoIdFromLocation();
    hintedThisVideo = false;    // a new video may spend one more first-run hint
    menuHintedThisVideo = false; // and one more arrow pulse, same budget shape
    hideMenuBubble();            // a callout must not outlive its video
    blankRecoveries = 0;        // and a fresh budget for blank-overlay recovery
    blankNextAt = 0;
    ttsStop(true);              // never carry a speaking line across videos
    ttsUserBase = 0;            // the next video is told afresh
    ttsAsked = 0;
    ttsSpoken = 0;              // the popup's counts describe THIS video
    ttsSkipped = 0;
    ttsSkipWhy = Object.create(null);   // the reasons belonged to that video
    ttsErr = "";                // and so does the reason they stayed silent
    ttsFailRun = 0;
    if (ttsLocalFallback) { ttsLocalFallback = false; ttsAheadOff = false; }  // tried again on a new video
    // These two belong to the video as much as the counts above do, and were
    // the only ones left running for the life of the tab. The popup's prompt
    // divides over by spoken and calls the answer "this video at this speed":
    // with spoken reset here and over carried across, one dense 2x video could
    // open the prompt on the next healthy video a dozen lines in, and the
    // "don't show again" it offers is permanent.
    ttsOverran = 0;
    ttsJumpCuts = 0;
    // …and the takeover trace with them. It only ever pushed and shifted, so
    // the diagnostic bundle's "last five cuts" could be five cuts from the
    // previous video under a "cut-short 0" for this one.
    ttsTrace.length = 0;
    rearmedForVideo = false;    // and one CC re-arm allowance
    armBlankWatch();            // re-arm the still-blank watchdog for this video
    transCache.clear();
    cueTrackId = "";            // the id describes transCache: reset together
                                // (NOT in teardownAll: a disable/enable cycle
                                // keeps the cache, so it must keep the id too)
    // A download in progress belongs to the video that was on screen: finishing
    // it here would name the file after the new one and keep spending on a
    // track nobody is watching any more.
    if (exportRun) exportRun.cancel = true;
    exportPlan = null;
    gtxNetFails = 0;
    gtxFellBack = false;        // the fallback is per-video
    cueTlangStatus = 0;         // the status describes the departed track
    refreshTlangGate();         // has the rate-limit window expired? ask, don't knock
    weEnabledCC = false;        // fresh video: re-evaluate caption state
    primeVisHits = 0;
    fileSubs = null;            // a file belongs to the video it was loaded for
    noSubsSeen = false;
    if (liveVid) {              // the next video gets its overlay back
      liveVid = "";
      document.documentElement.classList.toggle("ytds-active", !!settings.enabled);
    }
    hideNotice();
    teardownAll();
    ensureToggleButton(10);     // control-bar toggle persists across videos
    // Off a video page on Netflix/Crunchyroll there is nothing to ask for.
    if (settings.enabled && (currentVideoId || SITE.navEvent)) {
      ensureOverlay();
      sendConfig();             // ask inject.js for cues on the new video
      syncCaptions();           // auto-turn on YouTube CC so subs actually show
    }
  }

  // single listener instances (added once; never accumulate)
  if (SITE.navEvent) window.addEventListener(SITE.navEvent, onNav, true);
  // Entering or leaving fullscreen can change which element the adapter
  // mounts into (Crunchyroll fullscreens a wrapper, not the video's parent).
  function onFullscreenChange() {
    if (overlay && settings.enabled) setTimeout(() => { if (overlay && !orphaned) ensureOverlay(); }, 50);
    if (SITE.id !== "youtube") setTimeout(() => { if (!orphaned) ensureToggleButton(2); }, 60);
  }
  document.addEventListener("fullscreenchange", onFullscreenChange, true);
  window.addEventListener("message", onInjectMessage, false);

  // Belt-and-braces nav watcher (mirrors inject.js): shorts swipes change the
  // URL rapidly and the yt-navigate-finish timing there is less battle-tested
  // than on watch pages, so also poll the location. Only a genuine videoId
  // change triggers; the event handler stays authoritative otherwise.
  navPollTimer = setInterval(() => {
    try {
      // Liveness rides on a timer that already exists: in tlang mode a whole
      // video can play without one chrome.* call, so an orphaned script would
      // otherwise keep running (and keep the old overlay on screen) until
      // something finally threw.
      if (!extensionAlive()) { goOrphan(); return; }
      const v = videoIdFromLocation();
      // Leaving a Netflix/Crunchyroll watch page for browse (v === "") is a
      // navigation too: without it the cue loop and Spoken Captions kept
      // running there. YouTube has its own event for that.
      if (v !== currentVideoId && (v || !SITE.navEvent)) onNav();
    } catch (_e) { /* ignore */ }
  }, 500);

  // ---- blank-overlay recovery ----------------------------------------------
  // Reported case: a tab left on a video and restored when Chrome reopens shows
  // no subtitles, while a freshly opened tab is fine. On that path the player
  // can be back in place before our sniffer is listening, so no caption request
  // is ever seen and the run commits to the scrape fallback with nothing to
  // scrape. Rather than guess which of those happens, re-ask whenever the page
  // is restored or revealed with an empty overlay. sendConfig() bumps the nonce,
  // so a late reply from the previous attempt is discarded; the counter keeps a
  // genuinely caption-less video from looping.
  // Root cause of the reported case, confirmed by the user's own workaround
  // (only a manual CC toggle fixed it): a restored tab comes back with
  // YouTube's CC already pressed, so ensureCaptionsOn sees "already on" and
  // never clicks, and the player has no reason to re-request the track, so
  // inject.js never sees a timedtext URL and the overlay stays blank. Toggling
  // CC off and straight back on is exactly the hand fix; do that instead of
  // waiting for something that will not happen. End state is unchanged (on), so
  // weEnabledCC is deliberately left alone.
  function rearmCaptions() {
    const player = getPlayer();
    const cc = SITE.ccButton(player);
    if (!cc) return false;
    if (cc.getAttribute("aria-disabled") === "true") return false;
    if (cc.getAttribute("aria-pressed") !== "true") return false;   // not our case
    cc.click();                                                     // off
    setTimeout(() => {
      if (orphaned) return;                                         // a dead instance clicks nothing
      const p2 = getPlayer();
      const cc2 = SITE.ccButton(p2);
      if (cc2 && cc2.getAttribute("aria-pressed") !== "true") cc2.click();   // on
    }, 250);
    return true;
  }

  function recoverIfBlank(why) {
    if (orphaned) return;
    if (!settings.enabled) return;
    if (!videoIdFromLocation()) return;               // not a video page
    if (liveNow()) return;                            // nothing is missing here
    // "Already working" used to be just "cueList has entries", and a tab
    // restored from the back/forward cache carries the OLD video's cue list
    // back in its frozen heap, so the guard called a blank screen healthy and
    // every recovery trigger fell through. Cues only count as working when
    // something is actually painted: an empty overlay on a video page with
    // "cues" in hand is exactly the restored-tab disease.
    if (cueList && cueList.length &&
        !(overlay && overlay.classList.contains("ytds-empty"))) return;
    // An empty overlay with THIS video's cues in hand is usually just a
    // pause between lines, a paused video or an advert, and pressing CC off
    // and on through every silence was its own bug. Only an empty overlay
    // while a cue should be on screen means the lines are stuck.
    if (cueList && cueList.length && cueVideoId === videoIdFromLocation()) {
      if (isAdShowing()) return;
      const v = getVideo();
      if (!v || activeCueIdxAt(v.currentTime * 1000) < 0) return;
    }
    if (dragging) return;                             // don't fight a gesture
    // The budget used to be a lifetime three, twenty seconds apart, and a
    // YouTube-side limit window outlives all three (measured 2026-08-31: three
    // runs of eleven froze, each dead for the rest of the video with the
    // overlay holding its last line and the status row saying nothing). So it
    // paces instead of conceding: past the three quick shots the interval
    // widens (blankDelayMs), and cues actually arriving refills the budget
    // (onCues). Event-driven callers (bfcache, visibility) ride the same
    // pacing, so a burst of triggers cannot machine-gun the player either.
    if (Date.now() < blankNextAt) return;
    blankRecoveries++;
    blankNextAt = Date.now() + blankDelayMs();
    nocuesFallback = false;                           // let cue mode win again
    sendConfig();                                     // arm inject with a fresh nonce
    if (!rearmCaptions()) syncCaptions();              // else CC never armed at all
    void why;                                         // kept for debugging reads
  }

  // 20s for the three quick shots, then 40/80/160/300s capped: wide enough to
  // sit out a rate-limit window, alive enough to notice the moment it lifts.
  function blankDelayMs() {
    if (blankRecoveries <= MAX_BLANK_RECOVERIES) return 20000;
    return Math.min(20000 * Math.pow(2, blankRecoveries - MAX_BLANK_RECOVERIES), 300000);
  }

  // The reported case never fires visibilitychange: the tab is already visible
  // when the window comes back, so the real trigger is time: still blank a few
  // seconds after load means it is not coming.
  // Backstop only. The real trigger is inject.js's nocues (see onNoCues), which
  // fires at 6s and knows whether a caption request was ever made. This timer
  // exists for the case where nocues never arrives at all: e.g. the config
  // never reached inject, so it can afford to be slow and quiet.
  function armBlankWatch() {
    if (blankWatchTimer) clearTimeout(blankWatchTimer);
    blankWatchTimer = setTimeout(() => {
      blankWatchTimer = null;
      recoverIfBlank("timeout");
      // Persistent, not only mid-recovery: a pipe that dies MID-video (a track
      // refetch that never comes back) had no watcher at all once startup's
      // shots were spent: the other half of the same 2026-08-31 measurement.
      // Cheap while healthy: the guard above returns before touching anything.
      if (!orphaned && settings.enabled) armBlankWatch();
    }, blankDelayMs());
  }

  window.addEventListener("pageshow", onPageShow);
  function onPageShow(e) {
    if (orphaned) return;
    if (e && e.persisted) {
      // Back/forward cache. The heap comes back frozen-as-left: overlay blank,
      // CC reading "pressed", and the player never re-requests the caption
      // track on its own: measured live, with a manual CC off-then-on as the
      // instant cure. onNav() alone left the cure to the 20s watchdog (and the
      // stale-cue guard above used to block even that). Fire it now, and once
      // more after YouTube has had a moment to repaint on its own.
      blankRecoveries = 0;
      blankNextAt = 0;
      onNav();
      recoverIfBlank("bfcache");
      setTimeout(() => recoverIfBlank("bfcache-late"), 1200);
    } else armBlankWatch();
  }
  function onVisibilityForBlank() {
    if (document.visibilityState === "visible") recoverIfBlank("visible");
  }
  document.addEventListener("visibilitychange", onVisibilityForBlank);
  armBlankWatch();

  // ---- boot ----------------------------------------------------------------
  loadSettings().then(() => {
    applyStateToDom();
    syncCaptions();            // auto-enable YouTube CC so subtitles show on load
  });
})();
