// sites/generic/site.js: one adapter for the sites that need no player
// scripting of their own: bilibili, Vimeo, Prime Video, Disney+ and HBO Max. Same
// contract as sites/youtube/site.js (globalThis.DS_SITE). The per-site
// differences (which pages play a video, where the site draws its own
// subtitles, the title) are the table below; the page-side half is
// sites/generic/inject.js.
//
// Where the lines come from, per site:
//   bilibili  the video's CC/AI subtitle file (inject.js), else its own
//             subtitle layer, else the picture (OCR; most uploads burn them in)
//   Vimeo     the clip's text tracks (inject.js), else its caption layer
//   Prime     the player's own subtitle layer, read as it shows each line
//   Disney+   the player's own subtitle layer, read as it shows each line
//   HBO Max   the player's own subtitle layer, read as it shows each line
// The site's class names are not a public API and change: every lookup has
// a fallback that needs only the <video> element.
(() => {
  "use strict";
  if (globalThis.DS_SITE) return;

  const host = location.hostname;
  const SITES = [
    {
      id: "bilibili", name: "bilibili", match: /(^|\.)bilibili\.com$/,
      videoId() {
        const m = /\/video\/(BV[0-9A-Za-z]+|av\d+)/i.exec(location.pathname);
        if (m) {
          const p = new URLSearchParams(location.search).get("p");
          return m[1] + (p && p !== "1" ? "-p" + p : "");
        }
        const b = /\/bangumi\/play\/((?:ep|ss)\d+)/i.exec(location.pathname);
        return b ? b[1] : "";
      },
      captions: [".bpx-player-subtitle-panel-text", ".bili-subtitle-x-subtitle-panel-text",
        ".bilibili-player-video-subtitle .subtitle-item-text"],
      title: ["h1.video-title", ".video-title", ".mediainfo_mediaTitle__Zyiqh", "h1"],
      titleTail: /_哔哩哔哩_bilibili$|_bilibili$/,
    },
    {
      id: "vimeo", name: "Vimeo", match: /(^|\.)vimeo\.com$/,
      videoId() {
        const m = /\/(?:video\/)?(\d{5,})(?:\/|$)/.exec(location.pathname);
        return m ? m[1] : "";
      },
      captions: [".vp-captions", "[class*='CaptionsRenderer']", ".captions"],
      title: ["h1", ".vp-title-header a", "title"],
      titleTail: /\s+on Vimeo$/,
    },
    {
      id: "prime", name: "Prime Video", drm: true,
      match: /(^|\.)primevideo\.com$|(^|\.)amazon\.(com|co\.uk|de|co\.jp|fr|es|it|ca|com\.au|in|com\.br|com\.mx|nl|se|pl)$/,
      videoId() {
        // The player opens over the title's page; the page names the title.
        const m = /\/(?:detail|dp|gp\/video\/detail)\/([0-9A-Za-z.]{6,})/.exec(location.pathname);
        const playing = !!document.querySelector(".atvwebplayersdk-overlays-container, .webPlayerSDKContainer video, [id^='dv-web-player'] video");
        if (!playing) return "";
        return m ? m[1] : (location.pathname || "player");
      },
      captions: [".atvwebplayersdk-captions-text", ".atvwebplayersdk-captions-overlay span",
        ".atvwebplayersdk-captions-overlay", "[class*='atvwebplayersdk-captions-text']",
        "[class*='timedText']", "[class*='TimedText']"],
      title: [".atvwebplayersdk-title-text", "h1[data-automation-id='title']", "h1"],
      titleTail: /^(?:Prime Video|Amazon\.[a-z.]+)\s*:\s*|\s*[|:-]\s*Prime Video$/,
    },
    {
      id: "disney", name: "Disney+", drm: true, match: /(^|\.)disneyplus\.com$/,
      videoId() {
        const m = /\/(?:video|play)\/([0-9A-Za-z-]+)/.exec(location.pathname);
        return m ? m[1] : "";
      },
      captions: [".hive-subtitle-renderer-line", ".dss-subtitle-renderer-line",
        "[class*='subtitle-renderer-cue']", ".TimedTextOverlay"],
      title: [".title-field", "[data-testid='title']", "h1"],
      titleTail: /\s*[|-]\s*Disney\+$/,
    },
    {
      id: "hbomax", name: "HBO Max", drm: true, match: /(^|\.)(hbomax|max)\.com$/,
      videoId() {
        const m = /\/(?:video\/)?watch\/([\w/-]+)/.exec(location.pathname);
        if (m) return m[1].replace(/\/+$/, "");
        const hasPlayingVideo = deepAll("video", true).some((v) => {
          const r = v.getBoundingClientRect();
          return r.width > 120 && r.height > 60;
        });
        return hasPlayingVideo ? (location.pathname.replace(/\/+$/, "") || "player") : "";
      },
      captions: ['[data-testid="caption_renderer_overlay"]', '[class*="CaptionWindow"]',
        '[class*="CueBoxContainer"]', ".shaka-text-container"],
      title: ['[data-testid="player-ux-asset-title"]', '[data-testid="title"]', "h1"],
      titleTail: /\s*[|•-]\s*(?:HBO\s*)?Max$/i,
    },
  ];
  const S = SITES.find((s) => s.match.test(host));
  if (!S) return;

  // Disney+ draws part of its player inside open shadow roots: look there
  // too, a few levels deep. The list of shadow hosts is found by a walk of
  // the page at most every two seconds (this runs five times a second).
  let hostsAt = 0, hostsCache = [];
  function shadowHosts() {
    if (Date.now() - hostsAt < 2000) return hostsCache;
    hostsAt = Date.now();
    hostsCache = [];
    const walk = (root, depth) => {
      if (depth < 0 || hostsCache.length > 60) return;
      let all;
      try { all = root.querySelectorAll("*"); } catch (_e) { return; }
      for (const el of all) {
        if (!el.shadowRoot) continue;
        hostsCache.push(el.shadowRoot);
        walk(el.shadowRoot, depth - 1);
      }
    };
    walk(document, 2);
    return hostsCache;
  }
  function deepAll(selector, deep) {
    const out = [];
    try { out.push(...document.querySelectorAll(selector)); } catch (_e) { return out; }
    if (!deep) return out;
    for (const r of shadowHosts()) {
      try { out.push(...r.querySelectorAll(selector)); } catch (_e) { /* ignore */ }
    }
    return out;
  }

  const DEEP_SHADOW = S.id === "disney" || S.id === "hbomax" || S.id === "prime";
  const HIDE_NATIVE_CSS = ":host-context(html.ytds-active) [data-ytds-native] { " +
    "opacity: 0 !important; color: transparent !important; background: transparent !important; " +
    "text-shadow: none !important; pointer-events: none !important; }";
  const styledRoots = new WeakSet();
  function ensureShadowHideStyle(root) {
    if (!root || !(root instanceof ShadowRoot) || styledRoots.has(root)) return;
    styledRoots.add(root);
    try {
      const st = document.createElement("style");
      st.setAttribute("data-ytds-hide", "");
      st.textContent = HIDE_NATIVE_CSS;
      root.appendChild(st);
    } catch (_e) { /* ignore */ }
  }
  function markNativeCaption(el) {
    if (!el || (S.id !== "prime" && S.id !== "disney" && S.id !== "hbomax")) return;
    if (!document.documentElement.classList.contains("ytds-active")) return;
    const mark = (node) => {
      if (!node || node.id === "ytds-overlay" || (node.closest && node.closest("#ytds-overlay"))) return;
      if (node.querySelector && node.querySelector("video, #ytds-overlay")) return;
      if (!node.hasAttribute("data-ytds-native")) node.setAttribute("data-ytds-native", "");
      const root = node.getRootNode && node.getRootNode();
      if (root instanceof ShadowRoot) ensureShadowHideStyle(root);
    };
    mark(el);
    let cur = el.parentElement;
    for (let up = 0; cur && up < 3 && cur !== document.body && cur !== document.documentElement; up++, cur = cur.parentElement) {
      const tag = (typeof cur.className === "string" ? cur.className : "") + " " +
        (cur.id || "") + " " + (cur.getAttribute && (cur.getAttribute("data-testid") || "") || "");
      if (/caption|subtitle|timedtext/i.test(tag)) mark(cur);
    }
  }
  function nativeStillVisible() {
    if (S.id !== "prime" || !document.documentElement.classList.contains("ytds-active")) return false;
    const els = deepAll("[data-ytds-native]", DEEP_SHADOW);
    for (const el of els) {
      if (!el.isConnected || el.id === "ytds-overlay" || (el.closest && el.closest("#ytds-overlay"))) continue;
      if (!(el.textContent || "").trim()) continue;
      const r = el.getBoundingClientRect();
      if (r.height <= 4 || r.width <= 4) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") continue;
      if (parseFloat(cs.opacity) > 0.05) return true;
    }
    return false;
  }

  function videoId() { try { return S.videoId() || ""; } catch (_e) { return ""; } }
  function isVideoPage() { return !!videoId(); }
  // The video being watched: the largest one with a picture (Prime keeps a
  // muted trailer behind the player; bilibili may hold a preview).
  function getVideo() {
    if (!isVideoPage()) return null;
    let best = null, area = 0;
    for (const v of deepAll("video", DEEP_SHADOW)) {
      const r = v.getBoundingClientRect();
      const a = r.width * r.height;
      if (a > area && r.width > 80 && r.height > 45) { best = v; area = a; }
    }
    return best;
  }
  // The outermost element that is still the video's own size (the site's
  // controls and click layers are siblings further up), or the fullscreen
  // element: the same rule as Crunchyroll.
  function getPlayer() {
    const v = getVideo();
    if (!v) return null;
    // Inside a shadow root (Disney+) the page's stylesheets do not reach, and
    // a child added to a shadow host is not drawn: start from the outermost
    // host, in the light DOM, and mount beside it.
    let lightV = v;
    for (let r = v.getRootNode(); r && r.host; r = lightV.getRootNode()) lightV = r.host;
    const fs = document.fullscreenElement;
    if (fs && fs !== lightV && fs.contains(lightV)) return fs;
    const vr = v.getBoundingClientRect();
    let best = lightV.parentElement;
    if (!best || vr.width < 50 || vr.height < 50) return best;
    for (let el = best.parentElement; el && el !== document.body && el !== document.documentElement;
         el = el.parentElement) {
      const r = el.getBoundingClientRect();
      if (Math.abs(r.width - vr.width) > 4 || Math.abs(r.height - vr.height) > 4) break;
      best = el;
    }
    return best;
  }
  function boxText(el) {
    let out = "";
    const walk = (n) => {
      if (n.nodeType === 3) { out += n.data; return; }
      if (n.nodeType !== 1 || /^(RT|RP|SCRIPT|STYLE)$/.test(n.tagName) || n.id === "ytds-overlay") return;
      if (n.tagName === "BR") { out += "\n"; return; }
      const cs = getComputedStyle(n);
      if (cs.display === "none" || cs.visibility === "hidden") return;
      const own = cs.display !== "inline" && cs.display !== "contents";
      if (own) out += "\n";
      for (const c of n.childNodes) walk(c);
      if (own) out += "\n";
    };
    walk(el);
    const T = globalThis.__dsSubText;
    return T && T.cleanLine ? T.cleanLine(out) : out.replace(/\s+/g, " ").trim();
  }
  function fromTracks(v) {
    const T = globalThis.__dsSubText;
    if (!v || !T) return "";
    const parts = [];
    for (const tr of Array.from(v.textTracks || [])) {
      if (tr.mode !== "showing" || !/^(subtitles|captions|)$/.test(tr.kind || "")) continue;
      for (const c of Array.from(tr.activeCues || [])) {
        const t = T.cleanLine(T.decode(T.stripCueMarkup(c.text)));
        if (t && parts.indexOf(t) < 0) parts.push(t);
      }
    }
    return parts.join(" ");
  }
  // The site's own subtitle layer (hidden by site.css while we are active,
  // still readable). One selector wins: the first that shows any text.
  function readNativeCaption() {
    for (const sel of S.captions) {
      const els = deepAll(sel, DEEP_SHADOW);
      if (!els.length) continue;
      const parts = [];
      for (const el of els) {
        if (el.id === "ytds-overlay" || (el.closest && el.closest("#ytds-overlay"))) continue;
        const t = boxText(el);
        if (!t) continue;
        markNativeCaption(el);
        if (parts[parts.length - 1] !== t) parts.push(t);
      }
      if (parts.length) return parts.join(" ").trim();
    }
    const v = getVideo();
    return v ? fromTracks(v) : "";
  }
  function trackLang(trackId) {
    const i = String(trackId || "").lastIndexOf("|");
    return i >= 0 ? String(trackId).slice(i + 1) : "";
  }
  function videoTitle() {
    for (const sel of S.title) {
      if (sel === "title") break;
      const h = document.querySelector(sel);
      const t = h && (h.textContent || "").replace(/\s+/g, " ").trim();
      if (t) return t;
    }
    return (document.title || "").replace(S.titleTail, "").trim();
  }
  function seek(sec) {
    const v = getVideo();
    if (!v || sec < 0) return;
    try { v.currentTime = sec; } catch (_e) { /* ignore */ }
  }
  // Our own small bar in the player's top-right corner (the sites' control
  // bars are their own React/Vue trees): same button, same menu as on
  // Crunchyroll and Netflix.
  function toggleButtonHost(player) {
    if (!player || !isVideoPage()) return null;
    let bar = null;
    for (const c of player.children) if (c.classList && c.classList.contains("ytds-floatbar")) bar = c;
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "ytds-floatbar";
      for (const ev of ["mousedown", "pointerdown", "click", "dblclick"]) {
        bar.addEventListener(ev, (e) => e.stopPropagation());
      }
      player.appendChild(bar);
    }
    player.classList.add("ytds-host");
    return bar;
  }

  document.documentElement.setAttribute("data-ytds-site", S.id);
  globalThis.DS_SITE = Object.freeze({
    id: S.id,
    name: S.name,
    navEvent: "",
    toggleButtonClass: "ytds-floatbtn",
    // A protected picture (DRM) is drawn black into a canvas: the picture
    // cannot be read there, and these sites always send text subtitles.
    pictureReadable: !S.drm,
    videoId,
    isShorts: () => false,
    isVideoPage,
    getPlayer,
    getVideo,
    isAdShowing: () => false,
    readNativeCaption,
    controlsHidden: () => true,
    controlsBar: () => null,
    toggleButtonHost,
    ccButton: () => null,
    nativeStillVisible,
    trackLang,
    videoTitle,
    canonicalHref: () => location.origin + location.pathname + (S.id === "bilibili" && /[?&]p=\d/.test(location.search)
      ? "?p=" + new URLSearchParams(location.search).get("p") : ""),
    seek,
  });
})();
