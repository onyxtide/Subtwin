// sites/crunchyroll/inject.js: MAIN world, document_start. The Crunchyroll
// adapter's page-side half (partner: sites/crunchyroll/site.js). Loaded after
// sites/common/duck.js.
//
// Crunchyroll's player asks /playback/v<n>/<guid>/web/<device>/play for the
// episode; the JSON lists every subtitle file it offers (`subtitles`, and
// `captions` for [CC]) as { <lang>: { url, format } }. This reads that answer
// from the page's own request (nothing is requested on top of it except the
// one subtitle file shown), picks the track in the language being learned,
// parses it (ASS or WebVTT) and posts "cues" over the same protocol as the
// YouTube and Netflix adapters.
//
// Native subtitles: Crunchyroll draws soft subtitles in a layer next to the
// <video>, which is hidden while we are active. A stream with the subtitle
// burned into the picture cannot be hidden: with Crunchyroll's own subtitles
// set to Off/None the player streams the clean picture.
//
// NEVER throw into the page.
(() => {
  "use strict";
  if (window.__ytdsInjected) return;
  window.__ytdsInjected = true;

  const PLAY_RE = /\/playback\/v\d+\/([A-Za-z0-9]+)\/web\/[^/?#]+\/play(?:[?#]|$)/;

  function videoIdFromLocation() {
    const m = /\/watch\/([A-Za-z0-9]+)/.exec(location.pathname);
    return m ? m[1] : "";
  }

  let currentVideoId = videoIdFromLocation();
  let cfg = null;
  let reqNonce = 0;

  function post(type, extra) {
    try {
      window.postMessage(Object.assign(
        { source: "ytds-inject", type, videoId: currentVideoId, nonce: reqNonce },
        extra || {}
      ), location.origin);
    } catch (_e) { /* never throw */ }
  }

  // Language matching and the subtitle readers: sites/common/subtext.js
  // (loaded first), the same code the other sites and the reader's own
  // files use.
  const T = window.__dsSubText;
  const isSameLang = T.isSameLang;
  // Which language the second line is translated INTO, for a track in
  // trackL. The learning language is always on screen: subtitles already in
  // it (any script of it) get the reader's own language underneath; any other
  // track gets the learning language. With no learning language set, the old
  // single target.
  function forLangFor(trackL) {
    const learn = cfg && cfg.learnLang;
    if (learn && trackL && !T.isLangOf(trackL, learn)) return learn;
    return cfg && cfg.targetLang;
  }
  const parseVtt = T.parseTimed;
  const parseAss = T.parseAss;
  function parseAny(text, format) {
    const h = String(text || "").replace(/^﻿/, "").trimStart();
    if (format === "vtt" || /^WEBVTT/.test(h)) return parseVtt(h);
    return parseAss(h);
  }

  // ---- tracks from the playback answer -------------------------------------
  // play: { guid, videoIds (its guid, + the page it arrived on when it is
  // that page's answer), tracks: [{lang, kind, format, url}], audio }
  let play = null;
  // Every answer seen, by guid: the player asks for the NEXT episode near the
  // end of this one, and that answer must wait for its own page rather than
  // replace this one's.
  const plays = new Map();
  let shown = null;             // { videoId, url, lang }
  const textCache = new Map();  // url -> text

  function onPlay(json, guid) {
    if (!json || typeof json !== "object") return;
    const tracks = [];
    for (const [kind, map] of [["sub", json.subtitles], ["cc", json.captions]]) {
      for (const [lang, t] of Object.entries(map || {})) {
        if (!t || !t.url || lang === "none") continue;
        const format = t.format || (/\.vtt(\?|$)/.test(t.url) ? "vtt" : "ass");
        tracks.push({ lang: t.language || lang, kind, format, url: t.url });
      }
    }
    // The answer belongs to its own guid, and to the page it arrived on: an
    // audio switch loads the dub as another episode, and the address can
    // change before or after its answer arrives.
    const here = videoIdFromLocation();
    const audio = json.audioLocale || "";
    const cur = play && playIsFor(here) ? play : null;
    // Another guid answered on this page. With a different audio it is the
    // dub the viewer switched to (loaded as its own episode): it becomes this
    // page's answer. With the same audio it is a prefetch of the next
    // episode: kept for that page only.
    const forHere = guid === here || !cur || cur.guid === guid || (cur.audio !== audio);
    const entry = { guid, videoIds: forHere ? [guid, here] : [guid], tracks, audio };
    plays.set(guid, entry);
    while (plays.size > 6) plays.delete(plays.keys().next().value);
    if (forHere) { play = entry; produce(false); }
  }

  function pickTrack() {
    if (!play || !play.tracks.length) return null;
    const subs = play.tracks.filter((t) => t.kind === "sub");
    const ccs = play.tracks.filter((t) => t.kind === "cc");
    const all = subs.concat(ccs);
    const want = cfg && cfg.learnLang;
    return (want && all.find((t) => isSameLang(t.lang, want))) ||
      (want && all.find((t) => T.isLangOf(t.lang, want))) ||
      (want && all.find((t) => isSameLang(t.lang, cfg.targetLang))) ||
      (play.audio && all.find((t) => isSameLang(t.lang, play.audio))) ||
      all.find((t) => /^en/i.test(t.lang)) || all[0];
  }

  function playIsFor(vid) { return !!play && !!vid && play.videoIds.indexOf(vid) >= 0; }
  // On arriving at a page, an answer that came earlier for it (a prefetch).
  function adoptPlayFor(vid) {
    if (!vid || playIsFor(vid)) return;
    const p = plays.get(vid);
    if (p) play = p;
  }

  // "Nothing to show" for the episode and request it was meant for only.
  function postNocues(vid, nonce, extra) {
    if (videoIdFromLocation() === vid && nonce === reqNonce && cfg) post("nocues", extra);
  }
  async function fetchText(url) {
    let text = textCache.get(url);
    if (text != null) return text;
    const r = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    text = await r.text();
    textCache.set(url, text);
    while (textCache.size > 6) textCache.delete(textCache.keys().next().value);
    return text;
  }
  async function produce(force) {
    if (!cfg || !play) return;
    const vid = videoIdFromLocation();
    // An answer for the page we were on before a navigation is not this one.
    if (!playIsFor(vid)) return;
    const tr = pickTrack();
    const nonce = reqNonce;
    // No subtitle file at all in this version (dubs usually have none): say
    // so, so the reader is told instead of shown an empty box.
    if (!tr) { postNocues(vid, nonce, play.tracks.length ? {} : { reason: "notracks" }); return; }
    if (!force && shown && shown.videoId === vid && shown.url === tr.url) return;
    clearNocuesTimer();
    // A "sub" track of a dub often holds only the signs: no dialogue at all.
    // Then the [CC] track in the same language is the one to read.
    const tries = [tr].concat(tr.kind === "sub"
      ? play.tracks.filter((t) => t.kind === "cc" && T.isLangOf(t.lang, tr.lang)) : []);
    let cues = [], used = tr;
    for (const t of tries) {
      let text;
      // A failed fetch of the "sub" track still leaves its [CC] sibling to try.
      try { text = await fetchText(t.url); } catch (_e) { continue; }
      if (!cfg || videoIdFromLocation() !== vid || nonce !== reqNonce) return;
      cues = parseAny(text, t.format);
      used = t;
      if (cues.length) break;
    }
    if (!cfg || videoIdFromLocation() !== vid || nonce !== reqNonce) return;
    if (!cues.length) { postNocues(vid, nonce); return; }
    shown = { videoId: vid, url: used.url, lang: used.lang, format: used.format };
    currentVideoId = vid;
    post("cues", {
      cues, tcues: null, aligned: null, trackKind: "manual",
      sameLang: isSameLang(used.lang, forLangFor(used.lang)),
      forLang: forLangFor(used.lang),
      tlangStatus: 0,
      trackId: "cr:" + vid + ":" + used.kind + "|" + used.lang,
      audioLang: (play && play.audio) || "",
      nonce: reqNonce,
    });
  }

  // No answer for this page after a while: say so (once, for this request).
  let nocuesTimer = 0;
  function clearNocuesTimer() { if (nocuesTimer) { clearTimeout(nocuesTimer); nocuesTimer = 0; } }
  function armNocuesTimer() {
    clearNocuesTimer();
    const vid = videoIdFromLocation(), nonce = reqNonce;
    if (!vid) return;
    nocuesTimer = setTimeout(() => {
      nocuesTimer = 0;
      if (!shown || shown.videoId !== vid) postNocues(vid, nonce);
    }, 15000);
  }

  // ---- native subtitle layer: hidden while active ----------------------------
  // It is the sibling of the <video> that holds the cue list (a <ul>).
  let hiddenLayer = null;
  function syncNativeHidden() {
    try {
      const want = !!cfg && document.documentElement.classList.contains("ytds-active");
      const v = document.querySelector("video");
      const host = v && v.parentElement;
      let layer = null;
      if (host) {
        for (const c of host.children) {
          if (c === v || c.id === "ytds-overlay") continue;
          if (c.querySelector && c.querySelector("ul")) { layer = c; break; }
        }
      }
      if (hiddenLayer && (hiddenLayer !== layer || !want)) {
        hiddenLayer.style.visibility = ""; hiddenLayer = null;
      }
      if (want && layer && layer !== hiddenLayer) { layer.style.visibility = "hidden"; hiddenLayer = layer; }
    } catch (_e) { /* never throw */ }
  }

  // ---- episode changes --------------------------------------------------------
  setInterval(() => {
    try {
      const vid = videoIdFromLocation();
      if (vid !== currentVideoId) {
        currentVideoId = vid; shown = null;
        clearNocuesTimer();
        adoptPlayFor(vid);
        if (cfg && playIsFor(vid)) produce(false);   // its answer came first
        else if (cfg && vid) armNocuesTimer();
      }
      syncNativeHidden();
    } catch (_e) { /* never throw */ }
  }, 500);

  // Taken now, at document_start, before any page script could replace them.
  const shim = window.__dsVideoShim;
  const duck = window.__dsMakeDuck(post, () => shim());

  window.addEventListener("message", (evt) => {
    try {
      if (evt.source !== window || evt.origin !== location.origin) return;
      const d = evt.data;
      if (!d || d.source !== "ytds-content") return;
      if (d.type === "bye") {
        cfg = null; clearNocuesTimer(); syncNativeHidden();
        try { duck(false); } catch (_e) { /* ignore */ }
        return;
      }
      if (d.type === "config") {
        cfg = { targetLang: d.targetLang, learnLang: d.learnLang || "" };
        if (typeof d.nonce === "number") reqNonce = d.nonce;
        currentVideoId = videoIdFromLocation();
        adoptPlayFor(currentVideoId);
        if (playIsFor(currentVideoId)) produce(true);
        else armNocuesTimer();
      } else if (d.type === "export-request") {
        const text = shown && textCache.get(shown.url);
        const cues = text ? parseAny(text, shown.format) : [];
        post("exportdata", cues.length
          ? { ok: true, cues, tcues: null, aligned: null, transStatus: 0, exportId: d.exportId }
          : { ok: false, exportId: d.exportId });
      } else if (d.type === "ttsDuck") {
        duck(!!d.on, d.pct, d.fit, !!d.nav);
      }
    } catch (_e) { /* never throw */ }
  }, false);

  // ---- hooks: read the playback answer from the page's own request -----------
  // The site's own requests: relative, or to crunchyroll.com and its
  // subdomains (the API host is not always www).
  const sameOrigin = (url) => /^\/(?!\/)/.test(url) ||
    /^https:\/\/(?:[a-z0-9-]+\.)*crunchyroll\.com\//i.test(url);
  try {
    const rawFetch = window.fetch;
    window.fetch = function (res) {
      const p = rawFetch.apply(this, arguments);
      try {
        const url = typeof res === "string" ? res : (res && res.url) || String(res);
        const m = sameOrigin(url) && PLAY_RE.exec(url);
        if (m) p.then((r) => (r.ok ? r.clone().json() : null)).then((j) => j && onPlay(j, m[1])).catch(() => {});
      } catch (_e) { /* never break the site's request */ }
      return p;
    };
  } catch (_e) { /* never throw */ }
  try {
    const xOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        const u = String(url || "");
        const m = sameOrigin(u) && PLAY_RE.exec(u);
        if (m && !this.__dsPlayHooked) {
          this.__dsPlayHooked = true;
          this.addEventListener("load", () => {
            try {
              if (this.status < 200 || this.status >= 300) return;   // error JSON is no answer
              onPlay(this.responseType === "json" ? this.response : JSON.parse(this.responseText), m[1]);
            } catch (_e) { /* ignore */ }
          });
        }
      } catch (_e) { /* ignore */ }
      return xOpen.apply(this, arguments);
    };
  } catch (_e) { /* never throw */ }

})();
