// sites/more/inject.js: MAIN world, document_start. The page-side half of
// sites/more/site.js, for the sites in sites/more/list.js. Loaded after
// list.js, sites/common/subtext.js and sites/common/duck.js.
//
// Two jobs.
//
// 1. Which video. X, Instagram and Facebook show many at once, and none of
//    these sites says in its address which one is playing. This side picks the
//    one being watched and writes that on the element itself (data-ytds-on,
//    data-ytds-vid), so the content script, which reads those two attributes,
//    can never disagree with it.
//
// 2. Its subtitle file, where the site has one of its own for the whole video:
//      X         the HLS playlist lists a WebVTT track (often auto-made)
//      Facebook  the page's data lists an SRT file per language, the spoken
//                one and Meta's own machine translations of it
//      any site  a <track src> on the video element
//    HBO Max, MUBI, Cinobo and MasterClass send theirs in pieces inside a
//    protected stream, so there (and wherever nothing turns up) "nocues" is
//    posted and content.js reads the player's own subtitle layer as each line
//    shows. Instagram has no subtitles to give: only the picture is left.
//
// NEVER throw into the page.
(() => {
  "use strict";
  if (window.__ytdsInjected) return;
  const S = globalThis.__dsMoreSites && globalThis.__dsMoreSites.ofHost(location.hostname);
  if (!S) return;
  window.__ytdsInjected = true;
  const T = window.__dsSubText;

  // ---- which video is being watched ----------------------------------------
  const MIN_W = 200, MIN_H = 110;
  let active = null;                // the element
  let activeId = "";
  let shadowAt = 0, shadowList = [];
  // Some players keep their <video> in an open shadow root. Walking the whole
  // page for that is slow, so only when the page itself has none, and rarely.
  function shadowVideos() {
    if (Date.now() - shadowAt < 2000) return shadowList;
    shadowAt = Date.now();
    shadowList = [];
    const walk = (root, depth) => {
      for (const el of root.querySelectorAll("*")) {
        if (!el.shadowRoot) continue;
        shadowList.push(...el.shadowRoot.querySelectorAll("video"));
        if (depth < 4) walk(el.shadowRoot, depth + 1);
      }
    };
    walk(document, 0);
    return shadowList;
  }
  function allVideos() {
    const out = Array.from(document.querySelectorAll("video"));
    return out.length || S.feed ? out : shadowVideos().filter((v) => v.isConnected);
  }
  // The silent moving pictures of a home page or a GIF are not something to
  // subtitle. (In a feed, muted and looping is how every video plays.)
  function decoration(v) {
    if (S.id === "x") return /\/tweet_video\//.test(v.currentSrc || v.src || "");
    return !S.feed && v.muted && v.loop;
  }
  function inFullscreen(v) {
    const fs = document.fullscreenElement;
    if (!fs) return true;
    for (let n = v; n; n = n.getRootNode().host || null) if (fs === n || fs.contains(n)) return true;
    return false;
  }
  function pick() {
    let best = null, top = 0;
    const vw = innerWidth || 1, vh = innerHeight || 1;
    for (const v of allVideos()) {
      const r = v.getBoundingClientRect();
      if (r.width < MIN_W || r.height < MIN_H || decoration(v) || !inFullscreen(v)) continue;
      const seen = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) *
        Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      const share = seen / Math.min(r.width * r.height, vw * vh);
      if (S.feed && share < 0.35) continue;
      // The one that plays wins, and the one already chosen keeps its place
      // unless another is clearly ahead: two videos half on screen must not
      // take turns.
      const playing = !v.paused && !v.ended && v.readyState >= 2;
      const score = (S.feed ? seen : r.width * r.height) * (playing ? 4 : 1) * (v === active ? 1.5 : 1);
      if (score > top) { top = score; best = v; }
    }
    return best;
  }

  // What this element is playing, as a number that goes up when it is given
  // another video: the players keep one element and swap what is in it.
  const played = new WeakMap();
  let serial = 0;
  function serialOf(v) {
    const src = v.currentSrc || v.src || "";
    const dur = isFinite(v.duration) ? v.duration : 0;
    let p = played.get(v);
    if (!p) { p = { src, dur, n: ++serial }; played.set(v, p); return p.n; }
    if ((src && p.src && src !== p.src) || (dur && p.dur && Math.abs(dur - p.dur) > 2 && v.currentTime < 5)) p.n = ++serial;
    if (src) p.src = src;
    if (dur) p.dur = dur;
    return p.n;
  }
  // A value out of the page's own React data for this element: the first
  // string that fits, looking up from the video.
  function fromReact(v, fits, maxUp) {
    try {
      const k = Object.keys(v).find((x) => x.startsWith("__reactFiber$"));
      let f = k && v[k];
      for (let up = 0; f && up < maxUp; up++, f = f.return) {
        const hit = dig(f.memoizedProps, fits, 3, new Set());
        if (hit) return hit;
      }
    } catch (_e) { /* the page's internals changed: go without */ }
    return "";
  }
  function dig(o, fits, depth, seen) {
    if (!o || typeof o !== "object" || seen.has(o) || seen.size > 400) return "";
    if (typeof Node === "function" && o instanceof Node) return "";
    seen.add(o);
    const later = [];
    for (const k of Object.keys(o)) {
      if (k === "children" || k[0] === "_") continue;
      const val = o[k];
      if (typeof val === "string" || typeof val === "number") {
        const hit = fits(k, String(val));
        if (hit) return hit;
      } else if (val && typeof val === "object" && depth > 0) later.push(val);
    }
    for (const val of later) { const hit = dig(val, fits, depth - 1, seen); if (hit) return hit; }
    return "";
  }

  const X_MEDIA = /\/(?:amplify_video|ext_tw_video)(?:_thumb)?\/(\d+)\//;
  const madeId = new WeakMap();     // element -> { n, id }
  function siteId(v) {
    const n = serialOf(v);
    const had = madeId.get(v);
    if (had && had.n === n) return had.id;
    let id = "", sure = true;
    if (S.id === "x") {
      const m = X_MEDIA.exec(v.poster || "") || X_MEDIA.exec(v.currentSrc || "");
      id = m ? m[1] : fromReact(v, (_k, s) => { const r = X_MEDIA.exec(s); return r ? r[1] : ""; }, 25);
      if (!id) { id = "v" + n; sure = false; }
    } else if (S.id === "facebook") {
      id = fromReact(v, (k, s) => (/^video(?:FBID|ID)$/i.test(k) && /^\d{6,}$/.test(s) ? s : ""), 25);
      if (!id) {
        const m = /\/(?:videos|reel)\/(?:[^/]+\/)?(\d{6,})/.exec(location.pathname) || /[?&]v=(\d{6,})/.exec(location.search);
        id = m ? m[1] : "v" + n;
        sure = false;
      }
    } else if (S.id === "instagram") {
      const at = (p) => (/\/(?:reels?|p|tv)\/([\w-]{6,})/.exec(p) || [])[1] || "";
      const art = v.closest("article");
      const a = art && art.querySelector('a[href*="/reel/"], a[href*="/p/"]');
      id = (at(location.pathname) || at(a ? a.getAttribute("href") : "") || "v") + "." + n;
    } else {
      const m = S.id === "hbomax" ? /\/(?:video\/)?watch\/([\w/-]+)/.exec(location.pathname)
        : S.id === "mubi" ? /\/films\/([^/]+)\/(?:player|trailer)/.exec(location.pathname) : null;
      // Cinobo opens its player over whatever page it was on, and MasterClass
      // goes on to the next lesson in the same player: there the element says.
      return m ? m[1].replace(/\/+$/, "") : (location.pathname.replace(/\/+$/, "") || "/") + "~" + n;
    }
    // Not certain yet: the page may still be filling in. Asked again next time.
    if (sure || v.currentTime > 2) madeId.set(v, { n, id });
    return id;
  }

  function mark(v, id) {
    if (active && active !== v) {
      active.removeAttribute("data-ytds-on");
      active.removeAttribute("data-ytds-vid");
    }
    active = v;
    activeId = id;
    if (!v) return;
    if (v.getAttribute("data-ytds-on") !== "1") v.setAttribute("data-ytds-on", "1");
    if (v.getAttribute("data-ytds-vid") !== id) v.setAttribute("data-ytds-vid", id);
  }

  // ---- messages --------------------------------------------------------------
  let cfg = null;
  let reqNonce = 0;
  function post(type, extra) {
    try {
      window.postMessage(Object.assign(
        { source: "ytds-inject", type, videoId: activeId, nonce: reqNonce }, extra || {}
      ), location.origin);
    } catch (_e) { /* never throw */ }
  }
  function forLangFor(trackL) {
    const learn = cfg && cfg.learnLang;
    if (learn && trackL && !T.isLangOf(trackL, learn)) return learn;
    return cfg && cfg.targetLang;
  }

  // ---- subtitle files found ----------------------------------------------------
  // video id -> [{ lang, url, kind: "sub" | "ai", orig, format: "hls" | "text" }],
  // an empty list when the site has said that there are none.
  const found = new Map();
  const textCache = new Map();      // url -> cues
  let shown = null;                 // { id, url, cues }
  function setTracks(id, tracks) {
    if (!id) return;
    const had = found.get(id);
    if (had && had.length && !tracks.length) return;
    found.set(id, tracks);
    while (found.size > 400) found.delete(found.keys().next().value);
    if (cfg && id === activeId) produce(false);
  }
  function trackElements(v) {
    const out = [];
    for (const t of v.querySelectorAll("track[src]")) {
      if (!/^(subtitles|captions)$/.test(t.kind)) continue;
      if (!/^(https?|blob):/.test(t.src)) continue;
      out.push({ lang: t.srclang || "", url: t.src, kind: "sub", format: "text" });
    }
    return out;
  }
  function pickTrack(all) {
    const want = cfg && cfg.learnLang;
    return (want && all.find((t) => T.isSameLang(t.lang, want))) ||
      (want && all.find((t) => T.isLangOf(t.lang, want))) ||
      // What is spoken, before the site's own machine translations of it.
      all.find((t) => t.orig) ||
      (cfg && all.find((t) => T.isSameLang(t.lang, cfg.targetLang))) ||
      all.find((t) => t.kind !== "ai") || all[0];
  }
  async function getText(url) {
    const r = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.text();
  }
  const MAX_PIECES = 200;
  async function loadCues(t) {
    const hit = textCache.get(t.url);
    if (hit) return hit;
    let text = await getText(t.url);
    let cues;
    if (t.format === "hls") {
      const urls = text.split(/\r?\n/).filter((l) => l && l[0] !== "#").map((l) => new URL(l, t.url).href);
      if (!urls.length || urls.length > MAX_PIECES) throw new Error("pieces " + urls.length);
      const parts = new Array(urls.length);
      let next = 0;
      await Promise.all([0, 1, 2, 3].map(async () => {
        while (next < urls.length) { const i = next++; parts[i] = await getText(urls[i]); }
      }));
      // A line that runs over the edge of a piece is in both of them.
      const seen = new Set();
      cues = parts.flatMap((p) => T.parseTimed(p)).filter((c) => {
        const k = c.start + "|" + c.dur + "|" + c.text;
        return seen.has(k) ? false : seen.add(k);
      }).sort((a, b) => a.start - b.start);
    } else cues = T.parseTimed(text);
    textCache.set(t.url, cues);
    while (textCache.size > 8) textCache.delete(textCache.keys().next().value);
    return cues;
  }

  function nocues(id, nonce) {
    if (cfg && id === activeId && nonce === reqNonce) post("nocues");
  }
  async function produce(force) {
    if (!cfg || !activeId || !active) return;
    const id = activeId, nonce = reqNonce;
    const own = trackElements(active);
    const all = own.length ? own : found.get(id);
    if (!all) return;
    if (!all.length) { clearWait(); nocues(id, nonce); return; }
    const tr = pickTrack(all);
    if (!force && shown && shown.id === id && shown.url === tr.url) return;
    clearWait();
    let cues;
    try { cues = await loadCues(tr); } catch (_e) { nocues(id, nonce); return; }
    if (!cfg || activeId !== id || nonce !== reqNonce) return;
    if (!cues.length) { nocues(id, nonce); return; }
    shown = { id, url: tr.url, cues };
    const forLang = forLangFor(tr.lang);
    post("cues", {
      cues, tcues: null, aligned: null, trackKind: tr.kind === "ai" ? "asr" : "manual",
      sameLang: T.isSameLang(tr.lang, forLang), forLang, tlangStatus: 0,
      trackId: S.id + ":" + id + ":" + tr.kind + "|" + tr.lang,
    });
  }

  // Nothing turned up: say so, and content.js reads the player's own layer.
  const WAIT_MS = S.id === "x" ? 4000 : S.id === "facebook" ? 3000 : 1500;
  let waitTimer = 0;
  function clearWait() { if (waitTimer) { clearTimeout(waitTimer); waitTimer = 0; } }
  function armWait() {
    clearWait();
    const id = activeId, nonce = reqNonce;
    waitTimer = setTimeout(() => {
      waitTimer = 0;
      if (!shown || shown.id !== id) nocues(id, nonce);
    }, WAIT_MS);
  }
  function start() {
    if (S.id === "facebook" && !found.has(activeId)) scanPageData();
    armWait();
    produce(true);
  }

  // ---- X -----------------------------------------------------------------------
  // #EXT-X-MEDIA:TYPE=SUBTITLES,LANGUAGE="en",NAME="en (auto-generated)",URI="…"
  function onPlaylist(url, text) {
    const m = X_MEDIA.exec(url);
    if (!m || text.indexOf("#EXT-X-STREAM-INF") < 0) return;
    const tracks = [];
    for (const line of text.split(/\r?\n/)) {
      if (!/^#EXT-X-MEDIA:/.test(line) || !/[:,]TYPE=SUBTITLES(?:,|$)/.test(line)) continue;
      const attr = (k) => (new RegExp("[:,]" + k + '="([^"]*)"').exec(line) || [])[1] || "";
      const uri = attr("URI");
      if (!uri) continue;
      const href = new URL(uri, url).href;
      if (!/^https:\/\/video\.twimg\.com\//.test(href)) continue;
      const auto = /auto[-_ ]?generated|transcribes/i.test(line);
      tracks.push({ lang: attr("LANGUAGE"), url: href, kind: auto ? "ai" : "sub", format: "hls" });
    }
    setTracks(m[1], tracks);
  }

  // ---- Facebook ------------------------------------------------------------------
  // { id, captions_url, is_live_streaming, video_available_captions_locales:
  //   [{ locale: "en_US", captions_url, localized_creation_method }] }, anywhere
  // in the page's data or in an answer it fetches later.
  const liveIds = new Set();
  const srtName = (u) => String(u || "").split("?")[0].split("/").pop();
  function onFacebookVideo(o) {
    const id = String(o.id || o.videoId || "");
    if (!/^\d{6,}$/.test(id)) return;
    if (o.is_live_streaming === true) liveIds.add(id); else if (o.is_live_streaming === false) liveIds.delete(id);
    const ok = (u) => /^https:\/\/([\w-]+\.)*fbcdn\.net\//.test(String(u || ""));
    const tracks = [];
    for (const l of Array.isArray(o.video_available_captions_locales) ? o.video_available_captions_locales : []) {
      if (!l || !ok(l.captions_url)) continue;
      tracks.push({ lang: String(l.locale || "").replace(/_/g, "-"), url: l.captions_url,
        kind: l.localized_creation_method ? "ai" : "sub", format: "text",
        orig: srtName(l.captions_url) === srtName(o.captions_url) || !l.localized_creation_method });
    }
    if (!tracks.length && ok(o.captions_url)) tracks.push({ lang: "", url: o.captions_url, kind: "sub", orig: true, format: "text" });
    setTracks(id, tracks);
  }
  function walkData(root) {
    const stack = [root];
    for (let steps = 0; stack.length && steps < 600000; steps++) {
      const o = stack.pop();
      if (Array.isArray(o)) { for (const v of o) if (v && typeof v === "object") stack.push(v); continue; }
      if ("video_available_captions_locales" in o || ("captions_url" in o && !("locale" in o))) onFacebookVideo(o);
      for (const k in o) { const v = o[k]; if (v && typeof v === "object") stack.push(v); }
    }
  }
  function onFacebookText(text) {
    if (text.indexOf("captions_url") < 0) return;
    for (const line of text.split("\n")) {
      if (line.indexOf("captions_url") < 0) continue;
      try { walkData(JSON.parse(line.replace(/^for\s*\(;;\);/, ""))); } catch (_e) { /* not a whole object */ }
    }
  }
  const scanned = new WeakSet();
  function scanPageData() {
    for (const s of document.querySelectorAll('script[type="application/json"]')) {
      if (scanned.has(s)) continue;
      scanned.add(s);
      const text = s.textContent || "";
      if (text.indexOf("captions_url") < 0) continue;
      try { walkData(JSON.parse(text)); } catch (_e) { /* ignore */ }
    }
  }

  // ---- the player's own lines -------------------------------------------------------
  // Facebook draws its captions in a box without a name of its own. The words
  // in it are the words of our line, so that is how it is found; site.css hides
  // what is marked here while Subtwin's lines are up.
  const plain = (s) => String(s || "").replace(/\s+/g, "");
  let watched = null, watcher = null;
  function markOwnLines() {
    if (!cfg || !shown || shown.id !== activeId || !active) return;
    const at = active.currentTime * 1000;
    // Its clock and ours are not the same to the millisecond.
    const near = shown.cues.filter((c) => at > c.start - 400 && at < c.start + c.dur + 400)
      .map((c) => plain(c.text)).filter((s) => s.length > 1);
    if (!near.length) return;
    const vr = active.getBoundingClientRect();
    let box = active.parentElement;
    for (let up = 0; box && box.parentElement && up < 8; up++) {
      const r = box.parentElement.getBoundingClientRect();
      if (r.width > vr.width * 1.6 || r.height > vr.height * 1.6) break;
      box = box.parentElement;
    }
    if (!box) return;
    // The box is made anew for every line: told of that before it is painted,
    // it never shows through for a moment.
    if (box !== watched) {
      if (watcher) watcher.disconnect();
      watcher = new MutationObserver(() => { try { markOwnLines(); } catch (_e) { /* never throw */ } });
      watcher.observe(box, { childList: true, subtree: true });
      watched = box;
    }
    const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const bit = plain(n.data);
      const want = bit.length > 1 && near.find((s) => s.indexOf(bit) >= 0);
      let el = n.parentElement, hit = null;
      if (!want || !el || el.closest("[data-ytds-native], #ytds-overlay, .ytds-host > [class^='ytds-']")) continue;
      for (; el && el !== box && !el.contains(active); el = el.parentElement) {
        const all = plain(el.textContent);
        if (all.length > want.length + 2 || el.querySelector("button, input, a, svg, [role='button'], [role='slider']")) break;
        if (all === want) hit = el;
      }
      if (hit) { hit.setAttribute("data-ytds-native", ""); return; }
    }
  }

  // ---- a live broadcast ----------------------------------------------------------------
  // Live video has no end: its length is infinite, or keeps growing with the
  // clock. (A recording whose length the player learns piece by piece grows
  // too, but in leaps, far ahead of the clock.)
  let liveSaid = "", growth = { id: "" };
  function isLive() {
    const v = active;
    if (!v || v.readyState < 1) return false;
    if (S.id === "facebook" && liveIds.has(activeId)) return true;
    if (growth.id !== activeId) growth = { id: activeId, dur: 0, times: 0, inf: 0, from: 0, at: 0 };
    if (v.duration === Infinity) return ++growth.inf > 5;
    growth.inf = 0;
    const dur = v.duration || 0;
    if (!growth.dur || dur < growth.dur) { growth.from = dur; growth.at = Date.now(); growth.times = 0; }
    else if (dur > growth.dur + 0.5) growth.times++;
    growth.dur = dur;
    const passed = (Date.now() - growth.at) / 1000, grew = (dur - growth.from) / passed;
    return growth.times > 3 && passed > 10 && grew > 0.5 && grew < 2;
  }
  function tellLive() {
    if (!cfg || !activeId) return;
    const live = isLive();
    if (live && liveSaid !== activeId) { liveSaid = activeId; clearWait(); post("live", { live: true }); }
    else if (!live && liveSaid === activeId) { liveSaid = ""; post("live", { live: false }); }
  }

  // ---- the clock -------------------------------------------------------------------------
  let ticks = 0;
  setInterval(() => {
    try {
      if (document.hidden && active && active.isConnected) return;
      const v = pick();
      const id = v ? siteId(v) : "";
      if (v !== active || id !== activeId) {
        const moved = id !== activeId;
        mark(v, id);
        // content.js sees the new id within half a second and asks again; the
        // file can be fetched meanwhile.
        if (moved) { shown = null; clearWait(); if (cfg && id) start(); }
      } else if (v) mark(v, id);        // the site may have rebuilt the attributes
      if (cfg && ++ticks % 2 === 0) { tellLive(); markOwnLines(); }
    } catch (_e) { /* never throw */ }
  }, 300);

  const duck = window.__dsMakeDuck(post, () => {
    const v = active;
    if (!v || !v.isConnected) return null;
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
        cfg = null; clearWait();
        try { duck(false); } catch (_e) { /* ignore */ }
      } else if (d.type === "config") {
        cfg = { targetLang: d.targetLang, learnLang: d.learnLang || "" };
        if (typeof d.nonce === "number") reqNonce = d.nonce;
        liveSaid = "";
        if (activeId) start();
      } else if (d.type === "export-request") {
        const cues = shown && shown.id === activeId && shown.cues;
        post("exportdata", cues && cues.length
          ? { ok: true, cues, tcues: null, aligned: null, transStatus: 0, exportId: d.exportId }
          : { ok: false, exportId: d.exportId });
      } else if (d.type === "ttsDuck") {
        duck(!!d.on, d.pct, d.fit, !!d.nav);
      }
    } catch (_e) { /* never throw */ }
  }, false);

  // ---- hooks: read the answers to the page's own requests -------------------------------
  function watch(url) {
    let u;
    try { u = new URL(String(url || ""), location.href); } catch (_e) { return null; }
    if (S.id === "x" && u.hostname === "video.twimg.com" && /\.m3u8$/.test(u.pathname)) return (text) => onPlaylist(u.href, text);
    if (S.id === "facebook" && u.hostname === location.hostname && /^\/api\/graphql/.test(u.pathname)) return onFacebookText;
    return null;
  }
  if (S.id !== "x" && S.id !== "facebook") return;
  try {
    const rawFetch = window.fetch;
    window.fetch = function (res) {
      const p = rawFetch.apply(this, arguments);
      try {
        const fn = watch(typeof res === "string" ? res : (res && res.url) || res);
        if (fn) p.then((r) => (r.ok ? r.clone().text() : "")).then((s) => s && fn(s)).catch(() => {});
      } catch (_e) { /* never break the site's request */ }
      return p;
    };
  } catch (_e) { /* never throw */ }
  try {
    const xOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (_method, url) {
      try {
        // One element can be opened again for something else.
        this.__dsRead = watch(url);
        if (this.__dsRead && !this.__dsHooked) {
          this.__dsHooked = true;
          this.addEventListener("load", () => {
            try {
              const fn = this.__dsRead;
              if (!fn || this.status < 200 || this.status >= 300) return;
              const t = this.responseType;
              if (t === "" || t === "text") fn(this.responseText);
              else if (t === "arraybuffer") fn(new TextDecoder().decode(this.response));
            } catch (_e) { /* ignore */ }
          });
        }
      } catch (_e) { /* ignore */ }
      return xOpen.apply(this, arguments);
    };
  } catch (_e) { /* never throw */ }
})();
