// sites/youtube/site.js: the YouTube adapter for the isolated-world script.
//
// Everything content.js needs to know about ONE streaming site lives behind
// globalThis.DS_SITE: which video is playing, where the player and its
// <video> are, where to mount the control-bar button, how the native caption
// button is found, and when the page navigates. content.js (the shared core:
// overlay, translation, read-aloud, export) only ever asks DS_SITE, so a new
// site is a new folder under sites/ plus a manifest entry, not a fork of the
// core. Its MAIN-world partner, sites/youtube/inject.js, captures the caption
// track and drives the player (volume duck, playback-rate fit).
//
// Load order (manifest): fonts.js, this file, content.js.
(() => {
  "use strict";
  if (globalThis.DS_SITE) return;

  function videoIdFromLocation() {
    try {
      const u = new URL(location.href);
      // Shorts URLs carry the id in the path, not in ?v=. So does /embed/, and
      // this side has to agree with inject.js about that or the two disagree
      // about what is playing: everything gated on an id here goes quiet on an
      // embed page, including BOTH blank-overlay recoveries: the 20s watchdog
      // and the visibilitychange one, which return early when there is no id.
      // /embed/videoseries and /embed/live_stream are excluded for the same
      // reason as there: eleven legal id characters that are not an id.
      // /live/<id> is the third shape that carries the id in the path. It has
      // been in isVideoPage since it was written, so the button mounted and
      // nothing else did: no id meant produceCues returned at its second line
      // forever, every recovery that is gated on an id went quiet, and export
      // and summary had no complete track to work from. The two files have to
      // agree about this or they disagree about what is playing.
      const m = u.pathname.match(
        /^\/(?:shorts|embed|live)\/(?!videoseries\b|live_stream\b)([A-Za-z0-9_-]{6,})/);
      if (m) return m[1];
      // A channel's own live address (youtube.com/@name/live) plays the
      // broadcast in place and names no video; the watch page around the
      // player does. Without it nobody was told that the stream is live.
      if (/^\/(?:@[^/]+|(?:c|channel|user)\/[^/]+)\/live\/?$/.test(u.pathname)) {
        const w = document.querySelector("ytd-watch-flexy[video-id]");
        return (w && w.getAttribute("video-id")) || "";
      }
      return u.searchParams.get("v") || "";
    } catch (_e) {
      return "";
    }
  }

  function isShorts() {
    try { return /^\/shorts\//.test(location.pathname); } catch (_e) { return false; }
  }

  // A shorts page keeps a hidden #movie_player around (preloaded watch player,
  // complete with its own CC button), so query order must follow the page type
  // or the overlay/CC clicks land on the invisible player.
  // Only on a page that IS a video: the home page's hover preview and the
  // channel page's trailer are .html5-video-player too, and mounting there
  // put the button in a preview and had ensureCaptionsOn press its CC (D156).
  function isVideoPage() {
    try {
      return /^\/(watch|shorts\/|embed\/|live\/)/.test(location.pathname) ||
        /^\/(?:@[^/]+|(?:c|channel|user)\/[^/]+)\/live\/?$/.test(location.pathname);
    }
    catch (_e) { return false; }
  }
  function getPlayer() {
    // The player's id is the identity: #movie_player on watch / embed / live,
    // #shorts-player on Shorts. The bare-class fallback is only for a page
    // that has lost the id mid-navigation, and on the home, search and
    // channel pages the only .html5-video-player is the hover preview, which
    // used to get our toggle button and overlay. So the fallback is allowed
    // on video URLs only; the id lookup needs no such gate.
    if (isShorts()) {
      return document.getElementById("shorts-player") ||
             (isVideoPage() ? document.querySelector(".html5-video-player") : null);
    }
    return document.querySelector("#movie_player") ||
           (isVideoPage() ? document.querySelector(".html5-video-player") : null);
  }

  // YouTube plays its advertisements through the SAME media element, so while
  // one runs, currentTime is the AD's clock: a number that lands squarely on
  // this video's opening cues. Measured: two lines drawn over the ad and
  // read-aloud speaking them. The player says so on itself while it happens,
  // which is the only signal there is: the element, the URL and the video id
  // are all unchanged.
  function isAdShowing() {
    const p = getPlayer();
    if (!p || !p.classList) return false;
    return p.classList.contains("ad-showing") ||
           p.classList.contains("ad-interrupting");
  }

  // The active player's own video. The page-wide fallbacks are for a video
  // page only: on the home or search page the one <video> around is the hover
  // preview, and timing cues or ducking against it is timing them against a
  // different video.
  function getVideo() {
    const p = getPlayer();
    const own = p && p.querySelector("video");
    if (own) return own;
    if (!isVideoPage()) return null;
    return document.querySelector("video.html5-main-video") || document.querySelector("video");
  }

  // Caption text without ruby readings (<rt>, <rp>): 東京 over とうきょう
  // reads 東京, not 東京とうきょう.
  function textNoRuby(el) {
    if (!el.querySelector || !el.querySelector("rt, rp")) return el.textContent || "";
    const c = el.cloneNode(true);
    c.querySelectorAll("rt, rp").forEach((n) => n.remove());
    return c.textContent || "";
  }
  // Read the currently displayed native caption text (fallback path).
  // Read ONLY .ytp-caption-segment (the combined node would duplicate text),
  // scoped to the ACTIVE player so a hidden preloaded player can't leak text.
  function readNativeCaption() {
    const player = getPlayer();
    if (!player) return "";
    const segs = player.querySelectorAll(".ytp-caption-segment");
    if (!segs.length) return "";
    let parts = [];
    segs.forEach((s) => {
      const t = textNoRuby(s).trim();
      if (t) parts.push(t);
    });
    return parts.join(" ").replace(/\s+/g, " ").trim();
  }


  // The player hides its control bar by adding this class; the overlay lifts
  // over the bar only while it is shown.
  function controlsHidden(player) {
    return !!(player && player.classList && player.classList.contains("ytp-autohide"));
  }
  function controlsBar(player) {
    return player ? player.querySelector(".ytp-chrome-bottom") : null;
  }
  // Where the dual-subtitles toggle is mounted, and the class that makes it
  // look native there.
  function toggleButtonHost(player) {
    return player ? player.querySelector(".ytp-right-controls") : null;
  }
  // The native CC button: turning it on is what makes the player fetch the
  // caption track that inject.js captures.
  function ccButton(player) {
    return player ? player.querySelector(".ytp-subtitles-button") : null;
  }
  // The caption track's language, read off the captured track URL.
  function trackLang(trackId) {
    try { return new URL(trackId, location.href).searchParams.get("lang") || ""; }
    catch (_e) { return ""; }
  }
  function videoTitle() {
    // A Shorts page keeps the watch page's metadata around, hidden, with the
    // title of whatever was watched before. Read the active short's own title.
    const el = isShorts()
      ? document.querySelector("ytd-reel-video-renderer[is-active] h2, ytd-reel-video-renderer[is-active] .ytShortsVideoTitleViewModelShortsVideoTitle, ytd-reel-video-renderer[is-active] yt-formatted-string.ytd-reel-player-header-renderer")
      : document.querySelector("h1.ytd-watch-metadata yt-formatted-string, h1.title yt-formatted-string");
    if (el && el.textContent.trim()) return el.textContent.trim();
    return (document.title || "").replace(/\s*-\s*YouTube\s*$/i, "").trim();
  }
  // For the popup's diagnostic bundle: the page names itself, query params
  // beyond v dropped (the video id is the diagnosis, playlists are not).
  function canonicalHref() {
    const v = new URLSearchParams(location.search).get("v");
    return location.origin + location.pathname + (v ? "?v=" + v : "");
  }

  function seek(sec) {
    const v = getVideo();
    if (!v || sec < 0) return;
    try { v.currentTime = sec; } catch (_e) { /* a rig video has no setter */ }
  }

  globalThis.DS_SITE = Object.freeze({
    id: "youtube",
    name: "YouTube",
    navEvent: "yt-navigate-finish",   // fired by the SPA after each navigation
    toggleButtonClass: "ytp-button",
    videoId: videoIdFromLocation,
    isShorts,
    isVideoPage,
    getPlayer,
    getVideo,
    isAdShowing,
    readNativeCaption,
    controlsHidden,
    controlsBar,
    toggleButtonHost,
    ccButton,
    trackLang,
    videoTitle,
    canonicalHref,
    seek,
  });
})();
