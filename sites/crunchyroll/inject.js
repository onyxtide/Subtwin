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
      ), "*");
    } catch (_e) { /* never throw */ }
  }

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
  const CJK = /[　-ヿ㐀-鿿豈-﫿＀-￯]/;
  function joinText(a, b) {
    if (!a) return b;
    if (!b) return a;
    if (CJK.test(a.slice(-1)) && CJK.test(b.charAt(0))) return a + b;
    return a + " " + b;
  }
  function cleanLine(raw) {
    return raw.split("\n").map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean).reduce(joinText, "");
  }
  function assTime(s) {
    const m = /^(\d+):(\d{1,2}):(\d{1,2})(?:[.:](\d+))?/.exec(String(s || "").trim());
    if (!m) return NaN;
    return ((+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (m[4] ? parseFloat("0." + m[4]) : 0)) * 1000;
  }
  // Dialogue only: typesetting (signs placed with \pos/\move, vector drawings,
  // styles named for signs) is part of the picture, not the speech.
  const SIGN_STYLE = /sign|typeset|^ts\b|title|logo|caption box/i;
  // "Subtitle", "MainSubtitle", "EN_Subtitles" hold the dialogue, and "Design"
  // is not a sign: taken out before the test, or every line of such a file
  // was dropped as a sign.
  const isSignStyle = (style) => SIGN_STYLE.test(String(style || "").trim()
    .replace(/sub[\s_-]?titles?/ig, " ").replace(/design/ig, " ").trim());
  function parseAss(text) {
    const lines = String(text).replace(/\r/g, "").split("\n");
    let inEvents = false;
    let fmt = null;
    const byTime = new Map();
    const order = [];
    for (const line of lines) {
      const sec = /^\s*\[(.+)\]\s*$/.exec(line);
      if (sec) { inEvents = /events/i.test(sec[1]); fmt = null; continue; }
      if (!inEvents) continue;
      if (/^Format:/i.test(line)) {
        fmt = line.slice(line.indexOf(":") + 1).split(",").map((s) => s.trim().toLowerCase());
        continue;
      }
      if (!/^Dialogue:/i.test(line)) continue;
      const f = fmt || ["layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text"];
      const body = line.slice(line.indexOf(":") + 1);
      const parts = [];
      let i = 0;
      for (let k = 0; k < f.length - 1; k++) {
        const j = body.indexOf(",", i);
        if (j < 0) break;
        parts.push(body.slice(i, j)); i = j + 1;
      }
      parts.push(body.slice(i));
      const get = (name) => { const k = f.indexOf(name); return k >= 0 ? (parts[k] || "") : ""; };
      const raw = get("text");
      if (/\\(pos|move|p[1-9])\b|\\p[1-9]/.test(raw)) continue;
      if (isSignStyle(get("style"))) continue;
      const s = assTime(get("start")), e = assTime(get("end"));
      if (!isFinite(s) || !isFinite(e)) continue;
      const t = cleanLine(raw.replace(/\{[^}]*\}/g, "").replace(/\\[Nn]/g, "\n").replace(/\\h/g, " "));
      if (!t) continue;
      const key = Math.round(s) + "|" + Math.round(e);
      if (byTime.has(key)) {
        const c = byTime.get(key);
        if (c.text.indexOf(t) < 0) c.text = joinText(c.text, t);
      } else { const c = { s, e, text: t }; byTime.set(key, c); order.push(c); }
    }
    order.sort((a, b) => a.s - b.s);
    return order.map((c) => ({ start: Math.round(c.s), dur: Math.max(0, Math.round(c.e - c.s)), text: c.text, lastOff: Math.round(c.s) }));
  }
  function vttTime(v) {
    const m = /^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})/.exec(String(v).trim());
    if (!m) return NaN;
    return ((+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3])) * 1000 + (+m[4]);
  }
  function parseVtt(text) {
    const out = [];
    for (const blk of String(text).replace(/\r/g, "").split(/\n\n+/)) {
      const lines = blk.split("\n");
      const i = lines.findIndex((l) => l.indexOf("-->") >= 0);
      if (i < 0) continue;
      const [a, b] = lines[i].split("-->");
      const s = vttTime(a), e = vttTime(b);
      if (!isFinite(s) || !isFinite(e)) continue;
      const t = cleanLine(lines.slice(i + 1).join("\n").replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " "));
      if (t) out.push({ start: Math.round(s), dur: Math.max(0, Math.round(e - s)), text: t, lastOff: Math.round(s) });
    }
    return out;
  }
  function parseAny(text, format) {
    const h = String(text || "").replace(/^﻿/, "").trimStart();
    if (format === "vtt" || /^WEBVTT/.test(h)) return parseVtt(h);
    return parseAss(h);
  }

  // ---- tracks from the playback answer -------------------------------------
  // play: { guid, videoIds (its guid + the page it arrived on), tracks: [{lang, kind, format, url}], audio }
  let play = null;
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
    play = { guid, videoIds: [guid, videoIdFromLocation()], tracks, audio: json.audioLocale || "" };
    produce(false);
  }

  function pickTrack() {
    if (!play || !play.tracks.length) return null;
    const subs = play.tracks.filter((t) => t.kind === "sub");
    const ccs = play.tracks.filter((t) => t.kind === "cc");
    const all = subs.concat(ccs);
    const want = cfg && cfg.learnLang;
    return (want && all.find((t) => isSameLang(t.lang, want))) ||
      (want && all.find((t) => isSameLang(t.lang, cfg.targetLang))) ||
      (play.audio && all.find((t) => isSameLang(t.lang, play.audio))) ||
      all.find((t) => /^en/i.test(t.lang)) || all[0];
  }

  function playIsFor(vid) { return !!play && !!vid && play.videoIds.indexOf(vid) >= 0; }

  async function produce(force) {
    if (!cfg || !play) return;
    const vid = videoIdFromLocation();
    // An answer for the page we were on before a navigation is not this one.
    if (!playIsFor(vid)) return;
    const tr = pickTrack();
    // No subtitle file at all in this version (dubs usually have none): say
    // so, so the reader is told instead of shown an empty box.
    if (!tr) { post("nocues", play.tracks.length ? {} : { reason: "notracks" }); return; }
    if (!force && shown && shown.videoId === vid && shown.url === tr.url) return;
    const nonce = reqNonce;
    let text = textCache.get(tr.url);
    if (text == null) {
      try {
        const r = await fetch(tr.url, { credentials: "omit" });
        if (!r.ok) throw new Error("HTTP " + r.status);
        text = await r.text();
        textCache.set(tr.url, text);
        while (textCache.size > 6) textCache.delete(textCache.keys().next().value);
      } catch (_e) {
        if (videoIdFromLocation() === vid) post("nocues");
        return;
      }
    }
    if (videoIdFromLocation() !== vid || nonce !== reqNonce) return;
    const cues = parseAny(text, tr.format);
    if (!cues.length) { post("nocues"); return; }
    shown = { videoId: vid, url: tr.url, lang: tr.lang };
    currentVideoId = vid;
    post("cues", {
      cues, tcues: null, aligned: null, trackKind: "manual",
      sameLang: isSameLang(tr.lang, forLangFor(tr.lang)),
      forLang: forLangFor(tr.lang),
      tlangStatus: 0,
      trackId: "cr:" + vid + ":" + tr.kind + "|" + tr.lang,
      audioLang: (play && play.audio) || "",
      nonce: reqNonce,
    });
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
        if (cfg && playIsFor(vid)) produce(false);   // its answer came first
      }
      syncNativeHidden();
    } catch (_e) { /* never throw */ }
  }, 500);

  const duck = window.__dsMakeDuck(post, () => window.__dsVideoShim());

  window.addEventListener("message", (evt) => {
    try {
      if (evt.source !== window) return;
      const d = evt.data;
      if (!d || d.source !== "ytds-content") return;
      if (d.type === "bye") { cfg = null; syncNativeHidden(); return; }
      if (d.type === "config") {
        cfg = { targetLang: d.targetLang, learnLang: d.learnLang || "" };
        if (typeof d.nonce === "number") reqNonce = d.nonce;
        currentVideoId = videoIdFromLocation();
        if (playIsFor(currentVideoId)) produce(true);
        else setTimeout(() => { if (!shown && cfg) post("nocues"); }, 15000);
      } else if (d.type === "export-request") {
        const text = shown && textCache.get(shown.url);
        const cues = text ? parseAny(text) : [];
        post("exportdata", cues.length
          ? { ok: true, cues, tcues: null, aligned: null, transStatus: 0, exportId: d.exportId }
          : { ok: false, exportId: d.exportId });
      } else if (d.type === "ttsDuck") {
        duck(!!d.on, d.pct, d.fit, !!d.nav);
      }
    } catch (_e) { /* never throw */ }
  }, false);

  // ---- hooks: read the playback answer from the page's own request -----------
  const sameOrigin = (url) => /^\/(?!\/)/.test(url) || url.indexOf(location.origin + "/") === 0;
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
        if (m) {
          this.addEventListener("load", () => {
            try {
              onPlay(this.responseType === "json" ? this.response : JSON.parse(this.responseText), m[1]);
            } catch (_e) { /* ignore */ }
          });
        }
      } catch (_e) { /* ignore */ }
      return xOpen.apply(this, arguments);
    };
  } catch (_e) { /* never throw */ }

  window.__dsCrunchyParse = parseAny;   // for the test page only
})();
