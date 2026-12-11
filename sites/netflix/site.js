// sites/netflix/site.js: the Netflix adapter for the isolated-world script.
// Same contract as sites/youtube/site.js (globalThis.DS_SITE); see there.
// Its MAIN-world partner, sites/netflix/inject.js, captures the subtitle file
// and drives the player.
//
// Netflix's class names are not a public API and change; every lookup here
// has a fallback that only needs the <video> element.
(() => {
  "use strict";
  if (globalThis.DS_SITE) return;

  function videoId() {
    const m = /^\/watch\/(\d+)/.exec(location.pathname);
    return m ? m[1] : "";
  }
  function isVideoPage() { return !!videoId(); }
  function getVideo() {
    return document.querySelector(".watch-video video") || document.querySelector("video");
  }
  // The element the overlay is mounted in: the player view that holds the
  // picture and the controls, so the overlay goes fullscreen with them.
  function getPlayer() {
    if (!isVideoPage()) return null;
    const p = document.querySelector(".watch-video--player-view") ||
      document.querySelector("[data-uia='player']");
    if (p) return p;
    const v = getVideo();
    return v ? (v.closest("[data-uia*='player']") || v.parentElement) : null;
  }
  // Caption text without ruby readings (<rt>, <rp>): 東京 over とうきょう
  // reads 東京, not 東京とうきょう.
  function textNoRuby(el) {
    if (!el.querySelector || !el.querySelector("rt, rp")) return el.textContent || "";
    const c = el.cloneNode(true);
    c.querySelectorAll("rt, rp").forEach((n) => n.remove());
    return c.textContent || "";
  }
  // Netflix's own subtitle layer: hidden by site.css while we are active, but
  // still in the DOM, so the fallback can read it.
  function readNativeCaption() {
    const box = document.querySelector(".player-timedtext");
    if (!box) return "";
    const spans = box.querySelectorAll(".player-timedtext-text-container");
    const parts = [];
    (spans.length ? spans : [box]).forEach((s) => {
      const t = textNoRuby(s).replace(/\s+/g, " ").trim();
      if (t) parts.push(t);
    });
    return parts.join(" ").trim();
  }
  // Netflix takes its bottom controls out of the DOM while they are hidden.
  function controlsBar(player) {
    const root = player || document;
    return root.querySelector("[data-uia='controls-standard']") ||
      root.querySelector(".watch-video--bottom-controls-container");
  }
  function controlsHidden(player) { return !controlsBar(player); }
  // trackId is "nf:<movie>:<track>|<lang>" (inject.js builds it).
  function trackLang(trackId) {
    const i = String(trackId || "").lastIndexOf("|");
    return i >= 0 ? String(trackId).slice(i + 1) : "";
  }
  function videoTitle() {
    const el = document.querySelector("[data-uia='video-title']");
    const t = el && (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    if (t) return t;
    return (document.title || "").replace(/\s*[-|]\s*Netflix\s*$/i, "").replace(/^Netflix$/i, "").trim();
  }
  function canonicalHref() { return location.origin + location.pathname; }
  // Setting video.currentTime makes Netflix stop with an error; its own
  // player API seeks safely, and only the page world can reach it.
  function seek(sec) {
    try {
      window.postMessage({ source: "ytds-content", type: "seek", ms: Math.round(sec * 1000) }, location.origin);
    } catch (_e) { /* ignore */ }
  }

  // No in-player control bar of ours to borrow (the site's own bar is a React
  // tree that rebuilds as it hides), so the extension's button lives in a
  // small bar of its own in the player's top-right corner, shown while the
  // pointer is over the player. Same button, same menu as on YouTube.
  function toggleButtonHost(player) {
    if (!player || !isVideoPage()) return null;
    let bar = null;
    for (const c of player.children) if (c.classList && c.classList.contains("ytds-floatbar")) bar = c;
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "ytds-floatbar";
      // Presses on our bar are ours: the player must not read them as play/pause.
      for (const ev of ["mousedown", "pointerdown", "click", "dblclick"]) {
        bar.addEventListener(ev, (e) => e.stopPropagation());
      }
      player.appendChild(bar);
    }
    player.classList.add("ytds-host");
    return bar;
  }

  globalThis.DS_SITE = Object.freeze({
    id: "netflix",
    name: "Netflix",
    navEvent: "",                 // no event: content.js polls the URL
    toggleButtonClass: "ytds-floatbtn",
    videoId,
    isShorts: () => false,
    isVideoPage,
    getPlayer,
    getVideo,
    isAdShowing: () => false,     // ad-tier breaks: not handled yet
    readNativeCaption,
    controlsHidden,
    controlsBar,
    toggleButtonHost,
    ccButton: () => null,         // inject.js picks the track via the API
    trackLang,
    videoTitle,
    canonicalHref,
    seek,
  });
})();
