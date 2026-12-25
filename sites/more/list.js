// sites/more/list.js: the sites a reader switches on for themselves (Settings,
// Sites, or the popup while standing on one of them). One list, read by the
// service worker (which registers the scripts for the sites that are on), the
// popup, the settings page and both halves of the adapter.
//
// They are optional on purpose. A site added to the manifest's own list makes
// Chrome switch the extension off for everybody until they accept the wider
// access, and somebody who only watches YouTube has no reason to let Subtwin
// into Facebook.
//
//   drm   the picture is protected: the picture reader (OCR) cannot see it
//   feed  many short videos on one page: no "turn the subtitles on" advice,
//         and the picture reader is offered a few times at most
(() => {
  "use strict";
  if (globalThis.__dsMoreSites) return;
  const list = [
    { id: "hbomax", name: "HBO Max", url: "https://play.hbomax.com/", drm: true,
      origins: ["https://*.hbomax.com/*"] },
    { id: "mubi", name: "MUBI", url: "https://mubi.com/", drm: true,
      origins: ["https://mubi.com/*"] },
    { id: "cinobo", name: "Cinobo", url: "https://cinobo.com/", drm: true,
      origins: ["https://*.cinobo.com/*"] },
    { id: "masterclass", name: "MasterClass", url: "https://www.masterclass.com/",
      origins: ["https://www.masterclass.com/*"] },
    { id: "x", name: "X", url: "https://x.com/", feed: true,
      origins: ["https://x.com/*"] },
    { id: "instagram", name: "Instagram", url: "https://www.instagram.com/", feed: true,
      origins: ["https://www.instagram.com/*"] },
    { id: "facebook", name: "Facebook", url: "https://www.facebook.com/", feed: true,
      origins: ["https://www.facebook.com/*", "https://web.facebook.com/*"] },
  ];
  for (const s of list) { Object.freeze(s.origins); Object.freeze(s); }

  function hostFits(host, origin) {
    const want = /^https:\/\/([^/]+)\//.exec(origin)[1];
    return want.startsWith("*.") ? host === want.slice(2) || host.endsWith(want.slice(1)) : host === want;
  }
  const ofHost = (host) => list.find((s) => s.origins.some((o) => hostFits(String(host || ""), o))) || null;
  function ofUrl(url) {
    try {
      const u = new URL(url);
      return u.protocol === "https:" ? ofHost(u.hostname) : null;
    } catch (_e) { return null; }
  }
  const api = Object.freeze({ list: Object.freeze(list), ofHost, ofUrl, byId: (id) => list.find((s) => s.id === id) || null });
  try {
    Object.defineProperty(globalThis, "__dsMoreSites", { value: api, writable: false, configurable: false });
  } catch (_e) { /* already defined: keep the first */ }
})();
