// sites/netflix/inject.js: MAIN world, document_start. The Netflix adapter's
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
  // Which language the second line is translated INTO, for a track in
  // trackL. The learning language is always on screen: subtitles already in
  // it get the reader's own language underneath; any other track gets the
  // learning language. With no learning language set, the old single target.
  function forLangFor(trackL) {
    const learn = cfg && cfg.learnLang;
    if (learn && trackL && !isSameLang(trackL, learn)) return learn;
    return cfg.targetLang;
  }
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
      sameLang: isSameLang(trackLang, forLangFor(trackLang)),
      forLang: forLangFor(trackLang),
      tlangStatus: 0,
      // content.js reads the language off this through DS_SITE.trackLang
      trackId: "nf:" + vid + ":" + trackKey(t) + "|" + trackLang,
      audioLang: audioLangNow(),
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
  // subtitles Off, turn on the one in the language being learned (Options,
  // "Language I'm learning"), else the audio language. Once per movie, and
  // never over a choice the viewer made.
  let autoPickedFor = "";
  // The language of the audio playing now (picks a saved language pair).
  function audioLangNow() {
    try {
      const p = nfPlayer();
      const a = p && p.getAudioTrack && p.getAudioTrack();
      return String((a && (a.bcp47 || a.language)) || "");
    } catch (_e) { return ""; }
  }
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
      const want = cfg.learnLang;
      const cur = textTrack();
      // Netflix remembers the last subtitle language, so a track is usually
      // on already. Once per episode, a learning-language track wins over it;
      // a track the viewer picks after that is left alone.
      const learnT = want && list.find((t) => isSameLang(trackLangOf(t), want));
      if (cur) {
        if (learnT && !isSameLang(trackLangOf(cur), want)) p.setTimedTextTrack(learnT);
        return;
      }
      const audio = p.getAudioTrack && p.getAudioTrack();
      const al = audio && (audio.bcp47 || audio.language);
      // Learning language first, then the reader's own (the learning language
      // is then the translation line), then the audio's, then English.
      const pick = learnT ||
        (want && list.find((t) => isSameLang(trackLangOf(t), cfg.targetLang))) ||
        list.find((t) => isSameLang(trackLangOf(t), al)) ||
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

  // Ducking and speed sharing: sites/common/duck.js (loaded first).
  const duck = window.__dsMakeDuck(post, () => window.__dsVideoShim());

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
        cfg = { targetLang: d.targetLang, learnLang: d.learnLang || "" };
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
