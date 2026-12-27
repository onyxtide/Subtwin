// sites/generic/inject.js: MAIN world, document_start. The page-side half of
// sites/generic/site.js (bilibili, Vimeo, Prime Video, Disney+, HBO Max). Loaded after
// sites/common/subtext.js and sites/common/duck.js.
//
// Where a site hands its subtitle file to its own player, this reads it from
// the page's own request and posts "cues" over the same protocol as the other
// adapters:
//   bilibili  /x/player/(wbi/)v2 answers list the video's subtitles
//             (data.subtitle.subtitles: lan, subtitle_url); each is a JSON
//             file { body: [{ from, to, content }] } in seconds.
//   Vimeo     the player config (…/video/<id>/config, or window.playerConfig)
//             lists request.text_tracks: { lang, url (WebVTT), kind }.
// Prime Video, Disney+ and HBO Max fetch theirs in ways that change often (and Disney+
// from a worker): there, and wherever no file turns up, "nocues" is posted
// and content.js reads the player's own subtitle layer line by line, or the
// picture when the reader turned that on.
//
// NEVER throw into the page.
(() => {
  "use strict";
  if (window.__ytdsInjected) return;
  window.__ytdsInjected = true;

  const host = location.hostname;
  const SITE = /(^|\.)bilibili\.com$/.test(host) ? "bilibili"
    : /(^|\.)vimeo\.com$/.test(host) ? "vimeo"
    : /(^|\.)disneyplus\.com$/.test(host) ? "disney"
    : /(^|\.)(hbomax|max)\.com$/.test(host) ? "hbomax"
    : "prime";
  const T = window.__dsSubText;

  function videoIdFromLocation() {
    const p = location.pathname;
    if (SITE === "bilibili") {
      const m = /\/video\/(BV[0-9A-Za-z]+|av\d+)/i.exec(p);
      if (m) {
        const part = new URLSearchParams(location.search).get("p");
        return m[1] + (part && part !== "1" ? "-p" + part : "");
      }
      const b = /\/bangumi\/play\/((?:ep|ss)\d+)/i.exec(p);
      return b ? b[1] : "";
    }
    if (SITE === "vimeo") {
      const m = /\/(?:video\/)?(\d{5,})(?:\/|$)/.exec(p);
      return m ? m[1] : "";
    }
    if (SITE === "disney") {
      const m = /\/(?:video|play)\/([0-9A-Za-z-]+)/.exec(p);
      return m ? m[1] : "";
    }
    if (SITE === "hbomax") {
      const m = /\/(?:video\/)?watch\/([\w/-]+)/.exec(p);
      return m ? m[1].replace(/\/+$/, "") : (p.replace(/\/+$/, "") || "player");
    }
    const m = /\/(?:detail|dp|gp\/video\/detail)\/([0-9A-Za-z.]{6,})/.exec(p);
    return m ? m[1] : (p || "player");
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

  function forLangFor(trackL) {
    const learn = cfg && cfg.learnLang;
    if (learn && trackL && !T.isLangOf(trackL, learn)) return learn;
    return cfg && cfg.targetLang;
  }
  // bilibili's codes: "zh-CN", "zh-Hans", "ai-zh", "ai-en", "en-US".
  function normLang(l) {
    let c = String(l || "").replace(/^ai-/i, "");
    if (/^zh-?hans$/i.test(c) || c === "zh") c = "zh-CN";
    if (/^zh-?hant$/i.test(c)) c = "zh-TW";
    return c;
  }

  // ---- tracks found for the page ----------------------------------------------
  // found: { videoId, tracks: [{ lang, label, url, kind, format }] }
  let found = null;
  let shown = null;                 // { videoId, url, lang }
  const textCache = new Map();      // url -> cues

  function setTracks(vid, tracks) {
    if (!vid || !tracks.length) return;
    found = { videoId: vid, tracks };
    if (cfg && vid === videoIdFromLocation()) produce(false);
  }

  function pickTrack() {
    if (!found || !found.tracks.length) return null;
    const all = found.tracks;
    const want = cfg && cfg.learnLang;
    return (want && all.find((t) => T.isSameLang(t.lang, want))) ||
      (want && all.find((t) => T.isLangOf(t.lang, want))) ||
      (cfg && all.find((t) => T.isSameLang(t.lang, cfg.targetLang))) ||
      // A human-made track before an AI one, in the order the site lists them.
      all.find((t) => t.kind !== "ai") || all[0];
  }

  async function loadCues(t) {
    const hit = textCache.get(t.url);
    if (hit) return hit;
    const r = await fetch(t.url, { credentials: "omit", signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    let cues;
    if (t.format === "bcc") {
      const j = await r.json();
      cues = [];
      for (const it of (j && j.body) || []) {
        const s = Math.round(Number(it.from) * 1000), e = Math.round(Number(it.to) * 1000);
        const text = T.cleanLine(String(it.content || "").replace(/\\n/g, "\n"));
        if (!isFinite(s) || !isFinite(e) || !text) continue;
        cues.push({ start: s, dur: Math.max(0, e - s), text, lastOff: s });
      }
      cues.sort((a, b) => a.start - b.start);
    } else {
      cues = T.parseTimed(String(await r.text()).replace(/^﻿/, ""));
    }
    textCache.set(t.url, cues);
    while (textCache.size > 6) textCache.delete(textCache.keys().next().value);
    return cues;
  }

  function postNocues(vid, nonce, extra) {
    if (videoIdFromLocation() === vid && nonce === reqNonce && cfg) post("nocues", extra);
  }

  async function produce(force) {
    if (!cfg) return;
    const vid = videoIdFromLocation();
    if (!found || found.videoId !== vid) return;
    const tr = pickTrack();
    const nonce = reqNonce;
    if (!tr) return;
    if (!force && shown && shown.videoId === vid && shown.url === tr.url) return;
    clearNocuesTimer();
    let cues;
    try { cues = await loadCues(tr); } catch (_e) { postNocues(vid, nonce); return; }
    if (!cfg || videoIdFromLocation() !== vid || nonce !== reqNonce) return;
    if (!cues.length) { postNocues(vid, nonce); return; }
    shown = { videoId: vid, url: tr.url, lang: tr.lang };
    currentVideoId = vid;
    post("cues", {
      cues, tcues: null, aligned: null, trackKind: tr.kind === "ai" ? "asr" : "manual",
      sameLang: T.isSameLang(tr.lang, forLangFor(tr.lang)),
      forLang: forLangFor(tr.lang),
      tlangStatus: 0,
      trackId: SITE + ":" + vid + ":" + (tr.kind || "sub") + "|" + tr.lang,
      nonce: reqNonce,
    });
  }

  // No file for this page after a while: say so, and content.js reads the
  // player's own layer instead. Prime Video and Disney+ go there at once.
  let nocuesTimer = 0;
  function clearNocuesTimer() { if (nocuesTimer) { clearTimeout(nocuesTimer); nocuesTimer = 0; } }
  function armNocuesTimer() {
    clearNocuesTimer();
    const vid = videoIdFromLocation(), nonce = reqNonce;
    if (!vid) return;
    const wait = SITE === "prime" || SITE === "disney" || SITE === "hbomax" ? 1500 : 7000;
    nocuesTimer = setTimeout(() => {
      nocuesTimer = 0;
      if (!shown || shown.videoId !== vid) postNocues(vid, nonce);
    }, wait);
  }

  // ---- bilibili ---------------------------------------------------------------
  const BILI_PLAYER_RE = /\/x\/player\/(?:wbi\/)?v2(?:[?#]|$)/;
  function onBiliPlayer(json) {
    const data = json && json.data;
    const subs = data && data.subtitle && data.subtitle.subtitles;
    if (!Array.isArray(subs)) return;
    const tracks = [];
    for (const s of subs) {
      let url = String((s && s.subtitle_url) || "");
      if (!url) continue;
      if (url.startsWith("//")) url = "https:" + url;
      else if (url.startsWith("http:")) url = "https:" + url.slice(5);
      if (!/^https:\/\/[^/]*hdslb\.com\//.test(url) && !/^https:\/\/[^/]*bilibili\.com\//.test(url)) continue;
      const ai = /^ai-/i.test(String(s.lan || "")) || Number(s.ai_type) > 0 || Number(s.type) === 1;
      tracks.push({ lang: normLang(s.lan), label: String(s.lan_doc || s.lan || ""), url, kind: ai ? "ai" : "sub", format: "bcc" });
    }
    // Human subtitles first, the site's own order otherwise.
    tracks.sort((a, b) => (a.kind === "ai") - (b.kind === "ai"));
    setTracks(biliVideoId(data), tracks);
  }
  // The answer names its own video. Going to the next one, the player can ask
  // before the address changes: filed under the old address, its subtitles
  // showed over the old video for a moment and the new one ended up with none.
  function biliVideoId(data) {
    const here = videoIdFromLocation();
    const bv = String(data.bvid || "");
    if (!/^BV[0-9A-Za-z]+$/.test(bv) || !/^BV/.test(here)) return here;
    const part = Number(data.page_no) || 0;
    if (!part) return here.split("-p")[0] === bv ? here : bv;
    return bv + (part > 1 ? "-p" + part : "");
  }

  // ---- Vimeo ------------------------------------------------------------------
  const VIMEO_CFG_RE = /\/video\/(\d+)\/config(?:[?#/]|$)/;
  function onVimeoConfig(json, idHint) {
    const req = json && json.request;
    const list = req && req.text_tracks;
    if (!Array.isArray(list)) return;
    const vid = String((json.video && json.video.id) || idHint || videoIdFromLocation());
    const tracks = [];
    for (const t of list) {
      if (!t || !t.url) continue;
      let url;
      try { url = new URL(t.url, "https://player.vimeo.com/").href; } catch (_e) { continue; }
      if (!/^https:\/\/([a-z0-9-]+\.)*vimeo(cdn)?\.com\//.test(url)) continue;
      const kind = /auto/i.test(String(t.kind || "") + String(t.label || "")) ? "ai" : "sub";
      tracks.push({ lang: String(t.lang || ""), label: String(t.label || t.lang || ""), url, kind, format: "vtt" });
    }
    // The page's own address names the clip; a config for another one (a
    // related video preloading) is not this page's.
    const here = videoIdFromLocation();
    if (here && vid && here !== vid) return;
    setTracks(here || vid, tracks);
  }
  // An embed (player.vimeo.com) carries its config in the page itself.
  function vimeoInline() {
    try {
      const c = window.playerConfig;
      if (c && c.request) onVimeoConfig(c);
      const cp = window.vimeo && window.vimeo.clip_page_config;
      const url = cp && cp.player && cp.player.config_url;
      if (url && !found) {
        fetch(url, { credentials: "include" }).then((r) => (r.ok ? r.json() : null))
          .then((j) => j && onVimeoConfig(j)).catch(() => {});
      }
    } catch (_e) { /* never throw */ }
  }

  // ---- page changes -----------------------------------------------------------
  setInterval(() => {
    try {
      const vid = videoIdFromLocation();
      if (vid !== currentVideoId) {
        currentVideoId = vid; shown = null;
        clearNocuesTimer();
        if (cfg && found && found.videoId === vid) produce(false);
        else if (cfg && vid) { if (SITE === "vimeo") vimeoInline(); armNocuesTimer(); }
      }
    } catch (_e) { /* never throw */ }
  }, 500);

  // Ducking and speed sharing: sites/common/duck.js. The largest <video> is
  // the one being watched (Prime keeps a muted trailer behind the player).
  // Disney+ keeps its <video> inside a custom element's open shadow root.
  function allVideos() {
    const out = Array.from(document.querySelectorAll("video"));
    if (SITE !== "disney" && SITE !== "hbomax" && SITE !== "prime") return out;
    const walk = (root, depth) => {
      if (depth > 4) return;
      for (const el of root.querySelectorAll("*")) {
        if (!el.shadowRoot) continue;
        out.push(...el.shadowRoot.querySelectorAll("video"));
        walk(el.shadowRoot, depth + 1);
      }
    };
    walk(document, 0);
    return out;
  }
  function mainVideo() {
    let best = null, area = 0;
    for (const v of allVideos()) {
      const r = v.getBoundingClientRect();
      if (r.width * r.height > area) { best = v; area = r.width * r.height; }
    }
    return best;
  }
  const duck = window.__dsMakeDuck(post, () => {
    const v = mainVideo();
    if (!v) return null;
    return {
      getVolume: () => Math.round((v.volume || 0) * 100),
      setVolume: (x) => { v.volume = Math.max(0, Math.min(1, x / 100)); },
      getPlaybackRate: () => v.playbackRate || 1,
      setPlaybackRate: (r) => { v.playbackRate = r; },
    };
  });

  window.addEventListener("message", (evt) => {
    try {
      if (evt.source !== window || evt.origin !== location.origin) return;
      const d = evt.data;
      if (!d || d.source !== "ytds-content") return;
      if (d.type === "bye") {
        cfg = null; clearNocuesTimer();
        try { duck(false); } catch (_e) { /* ignore */ }
        return;
      }
      if (d.type === "config") {
        cfg = { targetLang: d.targetLang, learnLang: d.learnLang || "" };
        if (typeof d.nonce === "number") reqNonce = d.nonce;
        currentVideoId = videoIdFromLocation();
        if (found && found.videoId === currentVideoId) produce(true);
        else {
          if (SITE === "vimeo") vimeoInline();
          armNocuesTimer();
        }
      } else if (d.type === "export-request") {
        const cues = shown && textCache.get(shown.url);
        post("exportdata", cues && cues.length
          ? { ok: true, cues, tcues: null, aligned: null, transStatus: 0, exportId: d.exportId }
          : { ok: false, exportId: d.exportId });
      } else if (d.type === "ttsDuck") {
        duck(!!d.on, d.pct, d.fit, !!d.nav);
      }
    } catch (_e) { /* never throw */ }
  }, false);

  // ---- hooks: read the answers from the page's own requests -------------------
  function watch(url) {
    if (SITE === "bilibili") {
      if (/^(https?:)?\/\/api\.bilibili\.com\//.test(url) && BILI_PLAYER_RE.test(url)) return { fn: onBiliPlayer };
      return null;
    }
    if (SITE === "vimeo") {
      const m = VIMEO_CFG_RE.exec(url);
      if (m && /^(https:)?\/\/([a-z0-9-]+\.)*vimeo\.com\/|^\//.test(url)) return { fn: (j) => onVimeoConfig(j, m[1]) };
    }
    return null;
  }
  if (SITE === "bilibili" || SITE === "vimeo") {
    try {
      const rawFetch = window.fetch;
      window.fetch = function (res) {
        const p = rawFetch.apply(this, arguments);
        try {
          const url = typeof res === "string" ? res : (res && res.url) || String(res);
          const w = watch(url);
          if (w) p.then((r) => (r.ok ? r.clone().json() : null)).then((j) => j && w.fn(j)).catch(() => {});
        } catch (_e) { /* never break the site's request */ }
        return p;
      };
    } catch (_e) { /* never throw */ }
    try {
      const xOpen = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (method, url) {
        try {
          const w = watch(String(url || ""));
          if (w && !this.__dsHooked) {
            this.__dsHooked = true;
            this.addEventListener("load", () => {
              try {
                if (this.status < 200 || this.status >= 300) return;
                w.fn(this.responseType === "json" ? this.response : JSON.parse(this.responseText));
              } catch (_e) { /* ignore */ }
            });
          }
        } catch (_e) { /* ignore */ }
        return xOpen.apply(this, arguments);
      };
    } catch (_e) { /* never throw */ }
  }
})();
