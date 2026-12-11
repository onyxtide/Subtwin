// sites/crunchyroll/site.js: the Crunchyroll adapter for the isolated-world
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
  // The overlay mounts in the OUTERMOST element that is still the video's own
  // size: Crunchyroll's controls and click layers are siblings further up than
  // the video's parent, so a box mounted beside the <video> sat underneath
  // them and its drag grip could never be grabbed. In fullscreen, the
  // fullscreen element (else the box would be outside what is shown).
  function getPlayer() {
    const v = getVideo();
    if (!v) return null;
    const fs = document.fullscreenElement;
    if (fs && fs !== v && fs.contains(v)) return fs;
    const vr = v.getBoundingClientRect();
    let best = v.parentElement;
    if (!best || vr.width < 50 || vr.height < 50) return best;
    for (let el = best.parentElement; el && el !== document.body && el !== document.documentElement;
         el = el.parentElement) {
      const r = el.getBoundingClientRect();
      if (Math.abs(r.width - vr.width) > 4 || Math.abs(r.height - vr.height) > 4) break;
      best = el;
    }
    return best;
  }
  // Caption text without ruby readings (<rt>, <rp>): 東京 over とうきょう
  // reads 東京, not 東京とうきょう.
  function textNoRuby(el) {
    if (!el.querySelector || !el.querySelector("rt, rp")) return el.textContent || "";
    const c = el.cloneNode(true);
    c.querySelectorAll("rt, rp").forEach((n) => n.remove());
    return c.textContent || "";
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
      if (ul) return textNoRuby(ul).replace(/\s+/g, " ").trim();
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
    id: "crunchyroll",
    name: "Crunchyroll",
    navEvent: "",
    toggleButtonClass: "ytds-floatbtn",
    videoId,
    isShorts: () => false,
    isVideoPage,
    getPlayer,
    getVideo,
    isAdShowing: () => false,
    readNativeCaption,
    controlsHidden: () => true,     // no lift over the controls yet
    controlsBar: () => null,
    toggleButtonHost,
    ccButton: () => null,
    trackLang,
    videoTitle,
    canonicalHref: () => location.origin + location.pathname,
    seek,
  });
})();
