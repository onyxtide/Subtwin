// sites/more/site.js: the adapter (globalThis.DS_SITE, the same contract as
// sites/youtube/site.js) for the sites a reader switches on for themselves:
// HBO Max, MUBI, Cinobo, MasterClass, X, Instagram and Facebook. Loaded after
// sites/more/list.js. The page-side half, sites/more/inject.js, decides which
// video is being watched and marks it; this side only reads the mark.
//
// Where a site has no subtitle file of its own for the whole video, the lines
// are read as the player shows them, in this order:
//   1. the caption box of the player, by the names these players are known by
//   2. the text track the browser itself is drawing
//   3. any box over the picture that is named like a caption box and whose
//      text keeps changing: the sites rename theirs without notice
(() => {
  "use strict";
  if (globalThis.DS_SITE) return;
  const S = globalThis.__dsMoreSites && globalThis.__dsMoreSites.ofHost(location.hostname);
  if (!S) return;

  // The caption boxes of the players in use on these sites, outermost first.
  // site.css hides the same ones.
  const BOXES = {
    hbomax: ['[data-testid="caption_renderer_overlay"]', '[class*="CaptionWindow"]', '[class*="CueBoxContainer"]'],
    mubi: [".clpp-text-container"],
    cinobo: [".subtitles"],
  }[S.id] || [];
  const COMMON = S.feed ? [] : [".shaka-text-container", ".vjs-text-track-display", ".clpp-text-container",
    ".jw-captions", ".bmpui-ui-subtitle-overlay", ".theoplayer-texttracks", ".plyr__captions", ".playkit-subtitles"];
  const TITLE_TAIL = {
    hbomax: /\s*[|•-]\s*(?:HBO\s*)?Max$/i, mubi: /\s*[|-]\s*MUBI$/i, cinobo: /\s*[|-]\s*Cinobo$/i,
    masterclass: /\s*[|-]\s*MasterClass$/i, x: /\s*\/\s*X$/, instagram: /\s*[|•]\s*Instagram.*$/, facebook: /\s*\|\s*Facebook$/,
  }[S.id];

  // ---- the marked video ----------------------------------------------------------
  let vidEl = null, lookedAt = 0;
  function getVideo() {
    if (vidEl && vidEl.isConnected && vidEl.hasAttribute("data-ytds-on")) return vidEl;
    vidEl = document.querySelector("video[data-ytds-on]");
    // In an open shadow root: a slow look, so at most every two seconds.
    if (!vidEl && !S.feed && Date.now() - lookedAt > 2000 && !document.querySelector("video")) {
      lookedAt = Date.now();
      const walk = (root, depth) => {
        for (const el of root.querySelectorAll("*")) {
          if (vidEl) return;
          if (!el.shadowRoot) continue;
          vidEl = el.shadowRoot.querySelector("video[data-ytds-on]");
          if (!vidEl && depth < 4) walk(el.shadowRoot, depth + 1);
        }
      };
      walk(document, 0);
    }
    return vidEl;
  }
  function videoId() {
    const v = getVideo();
    return (v && v.getAttribute("data-ytds-vid")) || "";
  }
  // The outermost element that is still the video's own size, or the
  // fullscreen element: the same rule as the other sites.
  function getPlayer() {
    const v = getVideo();
    if (!v) return null;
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

  // An upright video in a feed carries the post's own text over its foot: the
  // lines stand higher there, as they do on YouTube Shorts.
  function upright() {
    const v = S.feed && getVideo();
    const r = v && v.getBoundingClientRect();
    return !!r && r.height > r.width * 1.2;
  }

  // ---- the player's own lines ---------------------------------------------------------
  const T = () => globalThis.__dsSubText;
  // The text of a caption box as lines: a break where the page breaks (<br>,
  // a box of its own), so two lines never fuse into one word.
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
    return T().cleanLine(out);
  }
  const shows = (el) => el.getClientRects().length > 0;
  function fromBoxes(selectors) {
    for (const sel of selectors) {
      const els = Array.from(document.querySelectorAll(sel)).filter((el, _i, all) =>
        shows(el) && !el.closest("#ytds-overlay") && !all.some((o) => o !== el && o.contains(el)));
      const parts = [];
      for (const el of els) {
        const t = boxText(el);
        if (t && parts.indexOf(t) < 0) parts.push(t);
      }
      if (parts.length) return parts.join(" ");
    }
    return "";
  }
  function fromTracks(v) {
    const parts = [];
    for (const tr of Array.from(v.textTracks || [])) {
      if (tr.mode !== "showing" || !/^(subtitles|captions|)$/.test(tr.kind || "")) continue;
      for (const c of Array.from(tr.activeCues || [])) {
        const t = T().cleanLine(T().decode(T().stripCueMarkup(c.text)));
        if (t && parts.indexOf(t) < 0) parts.push(t);
      }
    }
    return parts.join(" ");
  }

  // Names that caption boxes go by. Buttons, menus and settings share them
  // ("Subtitles: off"), so a box only counts once its text has changed while
  // the video plays, which a label's does not.
  const NAMED = ["aption", "ubtitle", "cue", "imedtext", "imed-text", "exttrack", "ext-track"]
    .flatMap((w) => ['[class*="' + w + '" i]', '[data-testid*="' + w + '" i]', '[id*="' + w + '" i]']).join(",");
  const CONTROL = "button, a, input, select, label, ul, ol, h1, h2, h3, h4, [role='button'], [role='menu'], " +
    "[role='dialog'], [role='listbox'], [role='radiogroup'], [role='tablist'], [role='slider']";
  const learned = new Set();
  const lastText = new Map();
  const keyOf = (el) => el.tagName + "|" + (el.getAttribute("class") || "") + "|" + (el.getAttribute("data-testid") || el.id || "");
  function guess(v) {
    const vr = v.getBoundingClientRect();
    let box = getPlayer();
    for (let up = 0; box && box.parentElement && box.parentElement !== document.body && up < 6; up++) {
      const r = box.parentElement.getBoundingClientRect();
      if (r.width > vr.width * 1.3 || r.height > vr.height * 1.3) break;
      box = box.parentElement;
    }
    if (!box) return "";
    let found = null;
    const taken = [];
    for (const el of box.querySelectorAll(NAMED)) {
      if (taken.some((o) => o.contains(el)) || el.contains(v) || el.closest("#ytds-overlay, .ytds-host > [class^='ytds-']")) continue;
      if (el.closest(CONTROL) || el.querySelector(CONTROL + ", svg, img")) continue;
      if (!shows(el)) continue;
      const text = boxText(el);
      if (!text || text.length > 400 || /^[\d\s:/.,%-]+$/.test(text)) continue;
      const r = el.getBoundingClientRect();
      const mid = (r.left + r.right) / 2;
      if (mid < vr.left || mid > vr.right || r.top < vr.top - 5 || r.bottom > vr.bottom + 5) continue;
      taken.push(el);
      const key = keyOf(el);
      const before = lastText.get(key);
      if (!learned.has(key)) {
        if (before !== undefined && before !== text && !v.paused) learned.add(key);
        lastText.set(key, text);
        if (lastText.size > 200) lastText.clear();
      }
      if (learned.has(key) && !found) found = { el, text };
    }
    if (!found) return "";
    if (!found.el.hasAttribute("data-ytds-native")) found.el.setAttribute("data-ytds-native", "");
    return found.text;
  }
  function readNativeCaption() {
    const v = getVideo();
    if (!v || !T()) return "";
    return fromBoxes(BOXES) || fromBoxes(COMMON) || fromTracks(v) || (S.feed ? "" : guess(v));
  }

  // ---- the rest of the contract ----------------------------------------------------------
  function trackLang(trackId) {
    const i = String(trackId || "").lastIndexOf("|");
    return i >= 0 ? String(trackId).slice(i + 1) : "";
  }
  function post() {
    const v = getVideo();
    return v && S.id === "x" ? v.closest("article") : null;
  }
  function videoTitle() {
    const p = post(), said = p && p.querySelector('[data-testid="tweetText"]');
    const t = said && (said.textContent || "").replace(/\s+/g, " ").trim();
    if (t) return t.length > 90 ? t.slice(0, 88).replace(/\s\S*$/, "") + "…" : t;
    return (document.title || "").replace(/^\(\d+\+?\)\s*/, "").replace(TITLE_TAIL, "").trim() || S.name;
  }
  function canonicalHref() {
    const p = post(), time = p && p.querySelector('a[href*="/status/"] time');
    if (time) return new URL(time.closest("a").getAttribute("href"), location.origin).href;
    const id = videoId();
    if (S.id === "facebook" && /^\d{6,}$/.test(id)) return location.origin + "/watch/?v=" + id;
    return location.origin + location.pathname;
  }
  function seek(sec) {
    const v = getVideo();
    if (!v || sec < 0) return;
    try { v.currentTime = sec; } catch (_e) { /* ignore */ }
  }
  // Our own small bar on the player, as on the other sites.
  function toggleButtonHost(player) {
    if (!player || !videoId()) return null;
    let bar = null;
    for (const c of player.children) if (c.classList && c.classList.contains("ytds-floatbar")) bar = c;
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "ytds-floatbar";
      for (const ev of ["mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "touchend", "click", "dblclick"]) {
        bar.addEventListener(ev, (e) => e.stopPropagation());
      }
      player.appendChild(bar);
    }
    player.classList.add("ytds-host");
    return bar;
  }

  document.documentElement.setAttribute("data-ytds-site", S.id);
  document.documentElement.setAttribute("data-ytds-more", "");
  globalThis.DS_SITE = Object.freeze({
    id: S.id,
    name: S.name,
    feed: !!S.feed,
    navEvent: "",
    toggleButtonClass: "ytds-floatbtn",
    pictureReadable: !S.drm,
    videoId,
    isShorts: upright,
    isVideoPage: () => !!videoId(),
    getPlayer,
    getVideo,
    isAdShowing: () => false,
    readNativeCaption,
    controlsHidden: () => true,
    controlsBar: () => null,
    toggleButtonHost,
    ccButton: () => null,
    trackLang,
    videoTitle,
    canonicalHref,
    seek,
  });
})();
