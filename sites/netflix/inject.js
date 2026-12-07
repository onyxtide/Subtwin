// sites/netflix/inject.js — MAIN world, document_start. The Netflix adapter's
// page-side half (its isolated-world partner is sites/netflix/site.js).
//
// What it does, and speaks the same postMessage protocol as the YouTube
// inject so content.js (the shared core) needs no Netflix knowledge:
//   - captures the subtitle file the Netflix player itself downloads (TTML /
//     IMSC or WebVTT), parses it into cues and posts "cues" to content.js;
//   - turns a subtitle track on (the audio language) when Netflix's own
//     subtitles are Off, because the file is only downloaded for a shown track;
//   - ducks the volume and shares the playback rate for read-aloud, on the
//     <video> element through a small shim with the YouTube player's API shape;
//   - seeks through Netflix's player API (setting video.currentTime directly
//     makes Netflix stop playback with an error).
//
// Netflix delivers its manifest over an encrypted channel on current builds,
// so the manifest (which maps file URLs to tracks) is a bonus here, not a
// requirement: the JSON.parse hook uses it when it fires, and otherwise a
// captured file is matched to whatever track the player says is showing.
//
// NEVER throw into the page: every hook body is wrapped in try/catch.
(() => {
  "use strict";
  if (window.__ytdsInjected) return;
  window.__ytdsInjected = true;

  // ---- Netflix player API (read-only use, plus track select and seek) ------
  function nfPlayer() {
    try {
      const vp = window.netflix.appContext.state.playerApp.getAPI().videoPlayer;
      const ids = vp.getAllPlayerSessionIds() || [];
      const id = ids.find((s) => String(s).indexOf("watch") === 0) || ids[0];
      return id ? vp.getVideoPlayerBySessionId(id) : null;
    } catch (_e) { return null; }
  }
  function videoIdFromLocation() {
    const m = /^\/watch\/(\d+)/.exec(location.pathname);
    return m ? m[1] : "";
  }
  // The movie id the player is on. On an episode change the URL leads and the
  // player follows a moment later; the URL is what content.js keys on too.
  function currentMovieId() {
    return videoIdFromLocation();
  }
  function textTrack() {
    try {
      const p = nfPlayer();
      const t = p && p.getTimedTextTrack && p.getTimedTextTrack();
      if (!t || t.isNoneTrack) return null;
      return t;
    } catch (_e) { return null; }
  }
  function trackLangOf(t) {
    return (t && (t.bcp47 || t.language)) || "";
  }

  let currentVideoId = videoIdFromLocation();
  let cfg = null;               // { targetLang } once content.js has asked
  let reqNonce = 0;

  function post(type, extra) {
    try {
      window.postMessage(Object.assign(
        { source: "ytds-inject", type, videoId: currentVideoId, nonce: reqNonce },
        extra || {}
      ), "*");
    } catch (_e) { /* never throw */ }
  }

  // Base-language match, with the two Chinese scripts kept apart (the same
  // rule the YouTube side uses).
  function isSameLang(track, target) {
    const norm = (c) => {
      c = String(c || "").toLowerCase();
      if (c === "zh-cn" || c === "zh-sg" || c === "zh-hans") return "zh-hans";
      if (c === "zh-tw" || c === "zh-hk" || c === "zh-hant") return "zh-hant";
      return c;
    };
    const a = norm(track), b = norm(target);
    if (!a || !b) return false;
    if (a === b) return true;
    const ab = a.split("-")[0], bb = b.split("-")[0];
    if (ab !== bb) return false;
    if (ab === "zh") return false;
    return true;
  }

  // ---- parsers -------------------------------------------------------------
  // TTML time expressions: "123456789t" (ticks), "12.5s", "1500ms",
  // "00:01:02.345", "00:01:02:12" (frames). Returns ms, or NaN.
  function ttmlTime(v, tickRate, frameRate) {
    v = String(v || "").trim();
    let m;
    if ((m = /^(\d+(?:\.\d+)?)t$/.exec(v))) return (parseFloat(m[1]) / tickRate) * 1000;
    if ((m = /^(\d+(?:\.\d+)?)ms$/.exec(v))) return parseFloat(m[1]);
    if ((m = /^(\d+(?:\.\d+)?)s$/.exec(v))) return parseFloat(m[1]) * 1000;
    if ((m = /^(\d+(?:\.\d+)?)m$/.exec(v))) return parseFloat(m[1]) * 60000;
    if ((m = /^(\d+(?:\.\d+)?)h$/.exec(v))) return parseFloat(m[1]) * 3600000;
    if ((m = /^(\d+):(\d{2}):(\d{2})(?:\.(\d+))?$/.exec(v))) {
      return ((+m[1]) * 3600 + (+m[2]) * 60 + (+m[3])) * 1000 +
        (m[4] ? parseFloat("0." + m[4]) * 1000 : 0);
    }
    if ((m = /^(\d+):(\d{2}):(\d{2}):(\d+)$/.exec(v))) {
      return ((+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4]) / frameRate) * 1000;
    }
    return NaN;
  }
  const CJK = /[　-ヿ㐀-鿿豈-﫿＀-￯]/;
  // Join two pieces of a wrapped line: no space between CJK characters.
  function joinText(a, b) {
    if (!a) return b;
    if (!b) return a;
    if (CJK.test(a.slice(-1)) && CJK.test(b.charAt(0))) return a + b;
    return a + " " + b;
  }
  function nodeText(node) {
    let out = "";
    for (const ch of node.childNodes) {
      if (ch.nodeType === 3) out += ch.nodeValue;
      else if (ch.nodeType === 1) {
        if (ch.localName === "br") out += "\n";
        else out += nodeText(ch);
      }
    }
    return out;
  }
  function cleanLine(raw) {
    return raw.split("\n").map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean).reduce(joinText, "");
  }
  function parseTtml(xml) {
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    if (doc.getElementsByTagName("parsererror").length) return [];
    const tt = doc.documentElement;
    const attr = (el, name) => {
      for (const a of el.attributes) if (a.localName === name) return a.value;
      return null;
    };
    const tickRate = parseFloat(attr(tt, "tickRate")) || 10000000;
    const frameRate = parseFloat(attr(tt, "frameRate")) || 30;
    const ps = doc.getElementsByTagNameNS("*", "p");
    // Two speakers on screen at once come as two <p> with the same times in
    // different regions; they are one moment, so they become one cue.
    const byTime = new Map();
    const order = [];
    for (const p of ps) {
      const b = ttmlTime(attr(p, "begin"), tickRate, frameRate);
      let e = ttmlTime(attr(p, "end"), tickRate, frameRate);
      if (!isFinite(b)) continue;
      if (!isFinite(e)) {
        const d = ttmlTime(attr(p, "dur"), tickRate, frameRate);
        e = isFinite(d) ? b + d : b + 2000;
      }
      const text = cleanLine(nodeText(p));
      if (!text) continue;
      const key = Math.round(b) + "|" + Math.round(e);
      if (byTime.has(key)) byTime.get(key).text = joinText(byTime.get(key).text, text);
      else { const c = { b, e, text }; byTime.set(key, c); order.push(c); }
    }
    order.sort((x, y) => x.b - y.b);
    return order.map((c) => ({
      start: Math.round(c.b), dur: Math.max(0, Math.round(c.e - c.b)),
      text: c.text, lastOff: Math.round(c.b),
    }));
  }
  function vttTime(v) {
    const m = /^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})/.exec(String(v).trim());
    if (!m) return NaN;
    return ((+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3])) * 1000 + (+m[4]);
  }
  function parseVtt(text) {
    const out = [];
    const blocks = String(text).replace(/\r/g, "").split(/\n\n+/);
    for (const blk of blocks) {
      const lines = blk.split("\n");
      const i = lines.findIndex((l) => l.indexOf("-->") >= 0);
      if (i < 0) continue;
      const [a, b] = lines[i].split("-->");
      const s = vttTime(a), e = vttTime(b);
      if (!isFinite(s) || !isFinite(e)) continue;
      const raw = lines.slice(i + 1).join("\n")
        .replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
      const t = cleanLine(raw);
      if (t) out.push({ start: Math.round(s), dur: Math.max(0, Math.round(e - s)), text: t, lastOff: Math.round(s) });
    }
    return out;
  }
  // What kind of subtitle file is this text, if any?
  function sniff(head) {
    const h = String(head || "").replace(/^﻿/, "").trimStart().slice(0, 400);
    if (/^WEBVTT/.test(h)) return "vtt";
    if (/^<\?xml|^<tt[\s>]/.test(h) && /<tt[\s>]/.test(h) && /ttml|ttaf1/i.test(h)) return "ttml";
    return "";
  }
  function parseAny(text) {
    const k = sniff(text);
    if (k === "vtt") return parseVtt(text);
    if (k === "ttml") return parseTtml(text);
    return [];
  }

  // ---- capture -------------------------------------------------------------
  // Files the player downloaded, newest last. A file is "used" once it has
  // been shown for a (movie, track); Netflix prefetches the NEXT episode's
  // subtitles near the end of this one, and that file must neither replace
  // the current cues nor be lost: it is what the next episode needs.
  const captured = [];          // [{ url, text, at, movieId?, lang? }]
  const MAX_CAPTURED = 8;
  const urlInfo = new Map();    // url -> { movieId, lang } from the manifest
  const usedUrls = new Set();
  let shownKey = "";            // movieId|trackKey the overlay has cues for
  let shownUrl = "";

  function trackKey(t) {
    return t ? String(t.trackId || t.new_track_id || trackLangOf(t)) : "";
  }

  function onSubtitleText(url, text) {
    if (!sniff(text)) return;
    if (captured.some((c) => c.url === url)) return;
    const info = urlInfo.get(url) || {};
    captured.push({ url, text, at: Date.now(), movieId: info.movieId || "", lang: info.lang || "" });
    while (captured.length > MAX_CAPTURED) captured.shift();
    maybeProduce(false);
  }

  // Pick the file for what is showing now and post it.
  function maybeProduce(force) {
    if (!cfg) return;
    const vid = currentMovieId();
    if (!vid) return;
    const t = textTrack();
    const key = vid + "|" + trackKey(t);
    if (!force && key === shownKey && shownUrl) return;   // already showing
    // A re-ask (new target language, re-enable) for what is already showing
    // keeps its file: the newest unused file may be the NEXT episode's.
    let pick = null;
    if (force && shownUrl && shownKey === key) pick = captured.find((c) => c.url === shownUrl) || null;
    // Best: a file the manifest says belongs to this movie (and language).
    const lang = trackLangOf(t);
    for (let i = captured.length - 1; i >= 0 && !pick; i--) {
      const c = captured[i];
      if (c.movieId && String(c.movieId) === vid &&
          (!lang || !c.lang || isSameLang(c.lang, lang))) pick = c;
    }
    // Otherwise the newest file not already shown for another movie/track.
    if (!pick) {
      for (let i = captured.length - 1; i >= 0 && !pick; i--) {
        const c = captured[i];
        if (c.movieId && String(c.movieId) !== vid) continue;
        if (!usedUrls.has(c.url) || (force && c.url === shownUrl)) pick = c;
      }
    }
    if (!pick) return;
    const cues = parseAny(pick.text);
    if (!cues.length) return;
    usedUrls.add(pick.url);
    shownKey = key;
    shownUrl = pick.url;
    currentVideoId = vid;
    const trackLang = lang || pick.lang || "";
    post("cues", {
      cues, tcues: null, aligned: null, trackKind: "manual",
      sameLang: isSameLang(trackLang, cfg.targetLang),
      forLang: cfg.targetLang,
      tlangStatus: 0,
      // content.js reads the language off this through DS_SITE.trackLang
      trackId: "nf:" + vid + ":" + trackKey(t) + "|" + trackLang,
      nonce: reqNonce,
    });
    clearNocuesTimer();
  }

  // If nothing arrives, say so: content.js then reads Netflix's own caption
  // text off the page (site.js readNativeCaption) instead.
  let nocuesTimer = 0;
  function clearNocuesTimer() { if (nocuesTimer) { clearTimeout(nocuesTimer); nocuesTimer = 0; } }
  function armNocuesTimer() {
    clearNocuesTimer();
    nocuesTimer = setTimeout(() => {
      nocuesTimer = 0;
      if (!shownUrl || !shownKey.startsWith(currentMovieId() + "|")) post("nocues");
    }, 12000);
  }

  // The file is only downloaded for a track that is shown. With Netflix's
  // subtitles Off, turn on the one in the audio language (the language being
  // learned). Once per movie, and never over a choice the viewer made.
  let autoPickedFor = "";
  function ensureTrackOn() {
    try {
      if (!cfg) return;
      const vid = currentMovieId();
      if (!vid || autoPickedFor === vid) return;
      const p = nfPlayer();
      if (!p || !p.getTimedTextTrackList) return;
      const list = (p.getTimedTextTrackList() || []).filter((t) =>
        t && !t.isNoneTrack && !t.isForcedNarrative && !t.isImageBased);
      if (!list.length) return;
      autoPickedFor = vid;
      if (textTrack()) return;                       // already showing one
      const audio = p.getAudioTrack && p.getAudioTrack();
      const al = audio && (audio.bcp47 || audio.language);
      const pick = list.find((t) => isSameLang(trackLangOf(t), al)) ||
        list.find((t) => /^en\b/i.test(trackLangOf(t))) || list[0];
      if (pick) p.setTimedTextTrack(pick);
    } catch (_e) { /* never throw */ }
  }

  // ---- watch for episode / track changes ------------------------------------
  let lastSeenKey = "";
  setInterval(() => {
    try {
      const vid = currentMovieId();
      if (vid !== currentVideoId) {
        currentVideoId = vid;
        shownKey = ""; shownUrl = "";
        if (cfg && vid) armNocuesTimer();
      }
      if (!cfg || !vid) return;
      ensureTrackOn();
      const key = vid + "|" + trackKey(textTrack());
      if (key !== lastSeenKey) { lastSeenKey = key; maybeProduce(false); }
    } catch (_e) { /* never throw */ }
  }, 500);

  // ---- video shim for ducking / rate sharing ----------------------------------
  // The YouTube player API shape (volume 0-100, playbackRate) on top of the
  // <video> element, so the duck and speed-sharing code below is the same code
  // the YouTube adapter runs.
  function activePlayer() {
    const v = document.querySelector("video");
    if (!v) return null;
    return {
      getVolume: () => Math.round((v.volume || 0) * 100),
      setVolume: (x) => { v.volume = Math.max(0, Math.min(1, x / 100)); },
      getPlaybackRate: () => v.playbackRate || 1,
      setPlaybackRate: (r) => { v.playbackRate = r; },
    };
  }

  // ---- read-aloud ducking + speed sharing -----------------------------------
  // (Netflix: activePlayer() above is a shim over the <video> element; the
  // notes below were written for YouTube's player API and hold the same.)
  // Lower the player's own audio while a spoken line plays, through the
  // player's API rather than video.volume — YouTube rewrites the element's
  // volume from its own state, so the element is the wrong place to argue.
  // Restore is POLITE: only when the value still sits where we put it. A user
  // who grabbed a control mid-speech has expressed a preference, and stomping
  // it to "restore" would be the louder bug. Both halves therefore remember
  // what they actually SET — never recompute at restore time: the duck depth
  // is a live setting, and the player may snap a rate to its own steps.
  let duckSavedVol = -1;
  let duckRestoreTo = -1;       // give-back ramp's destination (-1 = no ramp):
                                // the only honest "user volume" mid-restore        // the user's volume, to give back
  let duckSetVol = -1;          // the level we are holding (the ramp's target)
  // The 25%↔100% square wave was audible on every dense passage, so the two
  // transitions ramp over ~200ms instead of stepping. Ownership is no longer
  // "volume equals the target" — mid-ramp it never is — but "volume equals
  // the LAST VALUE WE WROTE": any other reading means the user grabbed the
  // slider, and the ramp stops where it stands rather than fighting them
  // (their later duck-off then simply drops the capture, as before).
  let duckLastWrote = -1;       // the polite-ownership comparand
  let duckRampTimer = 0;
  const DUCK_RAMP_MS = 200;
  const DUCK_RAMP_STEPS = 4;
  function duckRampClear() {
    if (duckRampTimer) { clearTimeout(duckRampTimer); duckRampTimer = 0; }
  }
  // A chain of setTimeouts, not setInterval — everything inject schedules runs
  // on setTimeout (the test clock's stated contract), and the chain form means
  // a cleared timer stops the whole ramp mid-flight.
  function duckRampTo(p, target, onDone) {
    duckRampClear();
    const from = p.getVolume();
    if (from === target) { duckLastWrote = target; if (onDone) onDone(); return; }
    let step = 0;
    const tick = () => {
      duckRampTimer = 0;
      let cur;
      try { cur = p.getVolume(); } catch (_e) { return; }
      if (cur !== duckLastWrote && cur !== from) return;   // user grabbed it
      step++;
      const v = step >= DUCK_RAMP_STEPS ? target
        : Math.round(from + (target - from) * step / DUCK_RAMP_STEPS);
      duckLastWrote = v;
      try { p.setVolume(v); } catch (_e) { return; }
      if (step >= DUCK_RAMP_STEPS) { if (onDone) onDone(); return; }
      duckRampTimer = setTimeout(tick, DUCK_RAMP_MS / DUCK_RAMP_STEPS);
    };
    duckRampTimer = setTimeout(tick, DUCK_RAMP_MS / DUCK_RAMP_STEPS);
  }
  function duckVolume(p, on, pct) {
    if (typeof p.getVolume !== "function" || typeof p.setVolume !== "function") return;
    if (on) {
      const share = Math.max(0, Math.min(100, typeof pct === "number" ? pct : 25));
      // A duck landing while the give-back ramp is still climbing must not
      // read the player: mid-ramp it holds a half-restored value, and saving
      // THAT as "the user's volume" walked the audio down a step per line —
      // 80→20→15→5→0 in four boundaries on a real 2x run (2026-09-01), and
      // the zero stuck until the page reloaded. The user's volume is the
      // ramp's TARGET; adopt it and let this duck start from there.
      // …but adopt POLITELY, like every other path here. The ramp stops itself
      // when the user grabs the slider, and it used to leave duckRestoreTo
      // standing — so the next line adopted a value the user had already
      // overruled and pushed the audio back down to a share of it. Their
      // reading is the preference the moment it stops being ours.
      if (duckSavedVol < 0 && duckRestoreTo >= 0) {
        duckRampClear();
        let cur = -1;
        try { cur = p.getVolume(); } catch (_e) { cur = -1; }
        if (duckLastWrote >= 0 && cur === duckLastWrote) {
          duckSavedVol = duckRestoreTo;
          duckRestoreTo = -1;
          duckSetVol = Math.round(duckSavedVol * share / 100);
          duckLastWrote = duckSetVol;
          p.setVolume(duckSetVol);
          return;
        }
        duckRestoreTo = -1;      // not ours any more: drop it and read them
      }
      if (duckSavedVol >= 0) {
        // Already ducked, and the depth moved under us: the popup's two volume
        // sliders sit together, so this one has to answer as promptly as the
        // other — a chasing ramp would lag the drag, so this branch still
        // steps. Recompute from the SAVED volume, never from the ducked one —
        // compounding would walk the audio down to nothing over a long line.
        const want = Math.round(duckSavedVol * share / 100);
        if (want !== duckSetVol && p.getVolume() === duckLastWrote) {
          duckRampClear();
          duckSetVol = want;
          duckLastWrote = want;
          p.setVolume(want);
        }
        return;
      }
      const v = p.getVolume();
      duckSavedVol = v;
      duckSetVol = Math.round(v * share / 100);
      duckLastWrote = v;                 // the ramp starts from their value
      duckRampTo(p, duckSetVol);
    } else {
      if (duckSavedVol < 0) return;
      const giveBack = duckSavedVol;
      if (p.getVolume() === duckLastWrote) {
        duckRestoreTo = giveBack;
        duckRampTo(p, giveBack, () => { duckLastWrote = -1; duckRestoreTo = -1; });
      }
      duckSavedVol = -1; duckSetVol = -1;
    }
  }

  // Speed sharing, one line at a time: when even 1.4× speech cannot fit a cue,
  // content.js sends `fit` — the absolute video rate at which it just would —
  // and the video slows toward it, never below 76% of the user's own rate
  // (the clamp a 200k-user competitor shipped). The moment the rate turns up
  // anywhere we did not put it, the dial moved under us. That used to latch a
  // hands-off for the REST of the video — and the first muted completeness run
  // caught the latch tripping at second zero of a fresh video: YouTube's own
  // session-rate restore (the "remember my speed" write) landed while the
  // first line's fit was already held, read as "the user grabbed the dial",
  // and every rate ask for the whole video was ignored (applied:0, player
  // pinned). Anyone with a remembered non-1x speed and read-aloud on hit the
  // same latch every single video. So a move is an EVENT now, not a state:
  // let go, tell content the new base, and let the next line decide against
  // it. A viewer's explicit choice still wins every gap — we never overwrite
  // it while not holding — and a dense line slowing under them is exactly
  // what the sizing (and D114's completeness mode) is FOR.
  let rateSavedBase = -1;       // the user's own rate, to give back
  let rateSet = -1;             // what the player actually became after our set
  let rateMoved = false;        // the dial moved under a hold JUST NOW (edge,
                                // rides one report; never a lasting hands-off)
  // Who owns the rate right now, said out loud. This side is the only one that
  // knows: content used to work it out by watching the element and reading
  // back our own slowdown as the viewer's choice — three separate bugs from
  // one wrong signal (采样器根修-方案 §二). Quiet when nothing changed, so a
  // per-line duck does not turn into a message storm.
  let rateSaid = "";
  function rateReport(p) {
    let cur = 0;
    try {
      if (p && typeof p.getPlaybackRate === "function") cur = p.getPlaybackRate() || 0;
    } catch (_e) { /* a player mid-teardown answers nothing */ }
    const applied = rateSet >= 0 ? rateSet : 0;
    // The viewer's own rate: what we saved when we took the wheel, or simply
    // what the player is at when we are not holding it.
    const base = rateSavedBase >= 0 ? rateSavedBase : cur;
    const stamp = applied + "|" + base + "|" + (rateMoved ? 1 : 0);
    if (stamp === rateSaid) return;
    rateSaid = stamp;
    post("ttsrate", { applied: applied, base: base, touched: rateMoved });
    rateMoved = false;              // an edge: said once, then over
  }
  function rateRestore(p, cur) {
    if (rateSavedBase < 0) return;
    if (cur === rateSet) p.setPlaybackRate(rateSavedBase);
    else rateMoved = true;          // their new rate stays; content re-learns it
    rateSavedBase = -1; rateSet = -1;
    rateReport(p);
  }
  function shareRate(p, on, fit) {
    if (typeof p.getPlaybackRate !== "function" ||
        typeof p.setPlaybackRate !== "function") return;
    const cur = p.getPlaybackRate();
    if (!on || typeof fit !== "number" || !(fit > 0)) {
      rateRestore(p, cur);                      // line over, or this line fits
      return;
    }
    if (rateSet >= 0 && cur !== rateSet) {      // moved since we set it: let
      rateMoved = true;                         // go, re-learn, next line
      rateSavedBase = -1; rateSet = -1;         // decides against the new base
      // Redundant today — duck() reports after every message, so this state
      // reaches content either way, and a mutation removing this line stays
      // green. Kept because shareRate's own contract is "report what you
      // changed": the day anything else calls it, this is what makes it true.
      rateReport(p);
      return;
    }
    const base = rateSavedBase >= 0 ? rateSavedBase : cur;
    if (fit >= base) {                          // fits at the user's own rate
      rateRestore(p, cur);
      return;
    }
    if (rateSavedBase < 0) rateSavedBase = base;
    // Snap UP to the player's 0.05 steps ourselves: its own snapping rounds
    // DOWN (measured on the real player), which would cut under the floor.
    // The epsilon keeps float dust (0.9*20 = 18.000…004) from ceiling one
    // step too far.
    //
    // The floor here is DEFENSE, not policy: content's sizing already floors
    // its asks (0.76 of the user's rate normally, 0.25 in "read everything"
    // mode — D114). When this line still said 0.76 it silently clamped every
    // completeness ask back up, and the first muted 2x run read over=37/40
    // with the sizing believing fits it never got. A quarter of the user's
    // rate matches the deepest ask content can make; anything below that is
    // a malformed message and gets the old refusal.
    const want = Math.max(0.25 * base, fit);
    p.setPlaybackRate(Math.ceil(want * 20 - 1e-9) / 20);
    rateSet = p.getPlaybackRate();              // read back all the same: the
                                                // comparand is what it BECAME
    if (rateSet === rateSavedBase) { rateSavedBase = -1; rateSet = -1; }
    rateReport(p);
  }

  function duck(on, pct, fit, nav) {
    try {
      const p = activePlayer();
      if (p) {
        duckVolume(p, on, pct);
        shareRate(p, on, fit);
      } else if (!on) {
        // Nothing to hand the capture back to — and this is the ordinary shape
        // of leaving a video, not an edge case: content stops read-aloud, and
        // by the time the message lands YouTube has already replaced the
        // player. Dropping the capture is not merely tidy. Carried forward, the
        // stale saved volume makes the next video's first duck decide it is
        // "already ducked to the right place" and set nothing at all, so the
        // line speaks over full-volume audio with no sign of why.
        duckRampClear();
        // duckRestoreTo with them: a ramp destination that outlives its player
        // is a volume from the previous video waiting to be adopted on this one.
        duckSavedVol = -1; duckSetVol = -1; duckLastWrote = -1; duckRestoreTo = -1;
        rateSavedBase = -1; rateSet = -1;
      }
      if (nav) { rateMoved = false; rateSaid = ""; }  // new video, fresh slate
      if (p) rateReport(p);
    } catch (_e) {
      duckRampClear();
      duckSavedVol = -1; duckSetVol = -1; duckLastWrote = -1; duckRestoreTo = -1;
      rateSavedBase = -1; rateSet = -1;
    }
  }


  function seekTo(ms) {
    try {
      const p = nfPlayer();
      if (p && typeof p.seek === "function") p.seek(Math.max(0, Math.round(ms)));
    } catch (_e) { /* never throw */ }
  }

  window.addEventListener("message", (evt) => {
    try {
      if (evt.source !== window) return;
      const d = evt.data;
      if (!d || d.source !== "ytds-content") return;
      if (d.type === "bye") { cfg = null; clearNocuesTimer(); return; }
      if (d.type === "config") {
        cfg = { targetLang: d.targetLang };
        if (typeof d.nonce === "number") reqNonce = d.nonce;
        currentVideoId = currentMovieId();
        ensureTrackOn();
        maybeProduce(true);
        if (!shownUrl || !shownKey) armNocuesTimer();
      } else if (d.type === "export-request") {
        // Netflix has no whole-track translation to fetch: export the original
        // and let content.js translate the rest as it does for its own engines.
        const pick = captured.find((c) => c.url === shownUrl);
        const cues = pick ? parseAny(pick.text) : [];
        post("exportdata", cues.length
          ? { ok: true, cues, tcues: null, aligned: null, transStatus: 0, exportId: d.exportId }
          : { ok: false, exportId: d.exportId });
      } else if (d.type === "ttsDuck") {
        duck(!!d.on, d.pct, d.fit, !!d.nav);
      } else if (d.type === "seek") {
        seekTo(Number(d.ms) || 0);
      }
    } catch (_e) { /* never throw */ }
  }, false);

  // ---- manifest (bonus: maps file URLs to movie + language) ---------------
  try {
    const origParse = JSON.parse;
    JSON.parse = function () {
      const value = origParse.apply(this, arguments);
      try {
        const m = value && (value.result || value);
        const tracks = m && (m.timedtexttracks || m.textTracks);
        if (m && m.movieId != null && Array.isArray(tracks)) {
          for (const t of tracks) {
            if (!t || t.isNoneTrack) continue;
            const dl = t.ttDownloadables || t.downloadables || {};
            for (const fmt of Object.values(dl)) {
              const urls = [];
              if (fmt && fmt.downloadUrls) urls.push(...Object.values(fmt.downloadUrls));
              if (fmt && Array.isArray(fmt.urls)) for (const u of fmt.urls) if (u && u.url) urls.push(u.url);
              for (const u of urls) urlInfo.set(u, { movieId: String(m.movieId), lang: t.language || t.bcp47 || "" });
            }
          }
        }
      } catch (_e) { /* never throw */ }
      return value;
    };
  } catch (_e) { /* never throw */ }

  // ---- hook XMLHttpRequest / fetch: read subtitle files the player loads ----
  // Only small text-ish responses are looked at, and only their first bytes
  // decide: media segments are binary and go straight through.
  const MAX_SUB_BYTES = 6 * 1024 * 1024;
  function textFromBody(body) {
    if (typeof body === "string") return body.length <= MAX_SUB_BYTES ? body : "";
    if (body instanceof ArrayBuffer) {
      if (body.byteLength > MAX_SUB_BYTES || body.byteLength < 16) return "";
      const head = new TextDecoder().decode(new Uint8Array(body, 0, Math.min(400, body.byteLength)));
      if (!sniff(head)) return "";
      return new TextDecoder().decode(body);
    }
    return "";
  }
  try {
    const XHR = XMLHttpRequest.prototype;
    const origOpen = XHR.open;
    const origSend = XHR.send;
    XHR.open = function (method, url) {
      try { this.__dsUrl = String(url || ""); } catch (_e) { /* ignore */ }
      return origOpen.apply(this, arguments);
    };
    XHR.send = function () {
      try {
        this.addEventListener("load", function () {
          try {
            if (this.status !== 200) return;
            const rt = this.responseType;
            if (rt !== "" && rt !== "text" && rt !== "arraybuffer") return;
            const text = textFromBody(rt === "arraybuffer" ? this.response : this.responseText);
            if (text) onSubtitleText(this.__dsUrl || this.responseURL, text);
          } catch (_e) { /* never throw */ }
        });
      } catch (_e) { /* ignore */ }
      return origSend.apply(this, arguments);
    };
  } catch (_e) { /* never throw */ }
  try {
    const origFetch = window.fetch;
    if (typeof origFetch === "function") {
      window.fetch = function (input) {
        const pr = origFetch.apply(this, arguments);
        try {
          const url = typeof input === "string" ? input : (input && input.url) || "";
          pr.then((res) => {
            try {
              if (!res || !res.ok) return;
              const ct = (res.headers.get("content-type") || "").toLowerCase();
              const len = +(res.headers.get("content-length") || 0);
              if (len > MAX_SUB_BYTES) return;
              if (!/xml|ttml|vtt|text\/plain|octet-stream/.test(ct)) return;
              res.clone().arrayBuffer().then((buf) => {
                const text = textFromBody(buf);
                if (text) onSubtitleText(url || res.url, text);
              }).catch(() => {});
            } catch (_e) { /* never throw */ }
          }, () => {});
        } catch (_e) { /* ignore */ }
        return pr;
      };
    }
  } catch (_e) { /* never throw */ }

  // Exposed for the test page only (no behaviour depends on it).
  window.__dsNetflixParse = parseAny;
})();
