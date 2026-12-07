// sites/crunchyroll/site.js — the Crunchyroll adapter for the isolated-world
// script. Same contract as sites/youtube/site.js (globalThis.DS_SITE).
// The player is a plain <video> in the top document; the overlay is mounted
// in its parent, beside Crunchyroll's own subtitle layer.
(() => {
  "use strict";
  if (globalThis.DS_SITE) return;

  function videoId() {
    const m = /\/watch\/([A-Za-z0-9]+)/.exec(location.pathname);
    return m ? m[1] : "";
  }
  function isVideoPage() { return !!videoId(); }
  function getVideo() { return isVideoPage() ? document.querySelector("video") : null; }
  function getPlayer() {
    const v = getVideo();
    return v ? v.parentElement : null;
  }
  // Crunchyroll's soft-subtitle layer (hidden by inject.js while active, but
  // still readable for the fallback).
  function readNativeCaption() {
    const v = getVideo();
    const host = v && v.parentElement;
    if (!host) return "";
    for (const c of host.children) {
      if (c === v || c.id === "ytds-overlay") continue;
      const ul = c.querySelector && c.querySelector("ul");
      if (ul) return (ul.textContent || "").replace(/\s+/g, " ").trim();
    }
    return "";
  }
  function trackLang(trackId) {
    const i = String(trackId || "").lastIndexOf("|");
    return i >= 0 ? String(trackId).slice(i + 1) : "";
  }
  function videoTitle() {
    const h = document.querySelector("h1.title, [data-t='episode-title'], h1");
    const t = h && (h.textContent || "").replace(/\s+/g, " ").trim();
    if (t) return t;
    return (document.title || "").replace(/\s*[-|]\s*Crunchyroll\s*$/i, "").trim();
  }
  function seek(sec) {
    const v = getVideo();
    if (!v || sec < 0) return;
    try { v.currentTime = sec; } catch (_e) { /* ignore */ }
  }

  globalThis.DS_SITE = Object.freeze({
    id: "crunchyroll",
    name: "Crunchyroll",
    navEvent: "",
    toggleButtonClass: "",
    videoId,
    isShorts: () => false,
    isVideoPage,
    getPlayer,
    getVideo,
    isAdShowing: () => false,
    readNativeCaption,
    controlsHidden: () => true,     // no lift over the controls yet
    controlsBar: () => null,
    toggleButtonHost: () => null,
    ccButton: () => null,
    trackLang,
    videoTitle,
    canonicalHref: () => location.origin + location.pathname,
    seek,
  });
})();
