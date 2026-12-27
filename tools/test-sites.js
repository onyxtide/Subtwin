// tools/test-sites.js: the sites a reader switches on (sites/more), the live
// video notice on YouTube, and the voice lists kept per key.
// Run: node tools/test-sites.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

let fails = 0, checks = 0;
function eq(name, got, want) {
  checks++;
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { fails++; console.log("FAIL " + name + "\n  got  " + g + "\n  want " + w); }
}
function world(extra) {
  const ctx = Object.assign({ console, URL, setTimeout, setInterval, clearTimeout, clearInterval, AbortSignal, TextDecoder }, extra || {});
  ctx.globalThis = ctx; ctx.self = ctx; ctx.window = ctx;
  return vm.createContext(ctx);
}
const run = (ctx, f) => vm.runInContext(read(f), ctx, { filename: f });

// ---- the list and the manifest say the same ------------------------------------
const L = world(); run(L, "sites/more/list.js");
const more = L.__dsMoreSites, man = JSON.parse(read("manifest.json"));
const id = (u) => (more.ofUrl(u) || {}).id || "";
eq("hbomax moved out of optional list", id("https://play.hbomax.com/video/watch/a/b"), "");
eq("cinobo subdomain", id("https://play.cinobo.com/"), "cinobo");
eq("cinobo.com itself", id("https://cinobo.com/"), "cinobo");
eq("not a lookalike", id("https://nothbomax.com/"), "");
eq("not a prefix trick", id("https://x.com.example.org/"), "");
eq("https only", id("http://x.com/a/status/1"), "");
eq("x", id("https://x.com/a/status/1"), "x");
eq("facebook on web.", id("https://web.facebook.com/reel/1"), "facebook");
eq("messenger is not in it", id("https://www.messenger.com/"), "");
eq("masterclass", id("https://www.masterclass.com/classes/a"), "masterclass");
eq("junk", id("not an address"), "");
const genericCs = man.content_scripts.filter((cs) => (cs.js || []).some((j) => j.startsWith("sites/generic/")));
eq("hbomax in generic content scripts", genericCs.length === 2 && genericCs.every((cs) =>
  cs.matches.includes("https://*.hbomax.com/*") && cs.matches.includes("https://*.max.com/*")), true);
eq("hbomax not in optional_host_permissions", man.optional_host_permissions.includes("https://*.hbomax.com/*"), false);
for (const s of more.list) {
  for (const o of s.origins) {
    eq(o + " is optional in the manifest", man.optional_host_permissions.includes(o), true);
    eq(o + " is not asked for at install", man.host_permissions.includes(o), false);
  }
}
eq("site ids are unique", new Set(more.list.map((s) => s.id)).size, more.list.length);
const bg = read("background.js");
for (const name of ["MORE_PAGE_JS", "MORE_UI_JS"]) {
  const m = new RegExp("const " + name + " = \\[([\\s\\S]*?)\\]").exec(bg);
  const files = (m ? m[1] : "").match(/"[^"]+"/g).map((x) => x.slice(1, -1));
  eq(name + " files exist", files.filter((f) => !fs.existsSync(path.join(root, f))), []);
}

// ---- a voice list stays with its key -----------------------------------------------
{
  const c = world({ chrome: undefined });
  run(c, "providers.js");
  const C = c.YTDS_CATALOG, P = c.YTDS_PROVIDERS;
  const by = (kind) => P.tts.list.find((p) => p.kind === kind);
  const grok = by("xai-tts") || P.tts.list.find((p) => /grok|xai/i.test(p.id));
  const google = by("google-tts");
  const tag = { ok: true, forBase: "https://api.x.ai/v1", forKey: "k1" };
  const items = [{ id: "ara" }, { id: "eve" }];
  const store = { [C.key(C.voiceKind(grok, "es"), grok.id, tag.forBase, tag.forKey)]: { items } };
  eq("one list for every language", (C.pickVoices(store, grok, "zh-CN", tag) || {}).items, items);
  eq("not for another key", C.pickVoices(store, grok, "zh-CN", Object.assign({}, tag, { forKey: "k2" })), null);
  // What 1.9.0 stored: the same list filed under the language of the day.
  const old = { [C.key("v es", grok.id, tag.forBase, tag.forKey)]: { items } };
  eq("a list from an older version still counts", (C.pickVoices(old, grok, "ja", tag) || {}).items, items);
  const g = { [C.key(C.voiceKind(google, "es"), google.id, tag.forBase, tag.forKey)]: { items } };
  eq("Google's list is for its language", (C.pickVoices(g, google, "es", tag) || {}).items, items);
  eq("and for no other", C.pickVoices(g, google, "ja", tag), null);
}

// ---- which video a YouTube address is ------------------------------------------------
{
  const at = (href, flexy) => {
    const u = new URL(href);
    const c = world({ location: { href, pathname: u.pathname, search: u.search, hostname: u.hostname, origin: u.origin },
      document: { querySelector: (q) => (/ytd-watch-flexy/.test(q) && flexy ? { getAttribute: () => flexy } : null), getElementById: () => null, documentElement: {} } });
    run(c, "sites/youtube/site.js");
    return [c.DS_SITE.videoId(), c.DS_SITE.isVideoPage()];
  };
  eq("watch", at("https://www.youtube.com/watch?v=abcdefghijk"), ["abcdefghijk", true]);
  eq("live with an id", at("https://www.youtube.com/live/abcdefghijk?t=1"), ["abcdefghijk", true]);
  eq("a channel's live address", at("https://www.youtube.com/@name/live", "abcdefghijk"), ["abcdefghijk", true]);
  eq("a channel's live address, no player yet", at("https://www.youtube.com/@name/live"), ["", true]);
  eq("a channel's other pages", at("https://www.youtube.com/@name/videos", "abcdefghijk"), ["", false]);
}

// ---- the page side: a subtitle file found in the page's own requests -----------------------
// A page of one video, a clock, and the answers the site would give.
async function page(host, o) {
  const posts = [], listeners = [], attrs = {};
  const video = { poster: o.poster || "", src: "blob:x", currentSrc: "blob:x", paused: false, ended: false, readyState: 4,
    duration: 60, currentTime: 3, muted: true, loop: false, isConnected: true, volume: 1, playbackRate: 1,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 }),
    getAttribute: (k) => (k in attrs ? attrs[k] : null), setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; },
    querySelectorAll: () => [], closest: () => null, parentElement: null, getRootNode: () => ({}) };
  if (o.react) video["__reactFiber$x"] = { memoizedProps: o.react, return: null };
  const u = new URL("https://" + host + (o.path || "/"));
  const c = world({
    location: { href: u.href, hostname: u.hostname, origin: u.origin, pathname: u.pathname, search: u.search },
    innerWidth: 1280, innerHeight: 720, performance,
    document: { hidden: false, fullscreenElement: null, querySelector: () => null, createElement: () => ({ style: {} }),
      querySelectorAll: (q) => (q === "video" ? [video] : /json/.test(q) ? (o.scripts || []).map((textContent) => ({ textContent })) : []) },
    addEventListener: (t, fn) => { if (t === "message") listeners.push(fn); },
    postMessage: (d) => { posts.push(d); },
    fetch: async (r) => {
      const url = String(r), body = o.answers[url];
      return { ok: body != null, status: body != null ? 200 : 404, text: async () => body || "", clone() { return this; } };
    },
    XMLHttpRequest: class { open() {} addEventListener() {} },
    MutationObserver: class { observe() {} disconnect() {} }, NodeFilter: { SHOW_TEXT: 4 },
  });
  const timers = [];
  c.setInterval = (fn, ms) => { const t = setInterval(fn, Math.min(ms, 20)); timers.push(t); return t; };
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 150));
  for (const f of ["sites/more/list.js", "sites/common/subtext.js", "sites/common/duck.js", "sites/more/inject.js"]) run(c, f);
  const win = vm.runInContext("window", c);
  for (const fn of listeners) fn({ source: win, origin: u.origin, data: { source: "ytds-content", type: "config", nonce: 7, targetLang: o.target || "es", learnLang: o.learn || "" } });
  if (o.pageAsks) await c.fetch(o.pageAsks);
  await new Promise((r) => setTimeout(r, 420));
  timers.forEach(clearInterval);
  return { posts, vid: attrs["data-ytds-vid"] };
}
const VTT = (w) => "WEBVTT\n\n00:01.000 --> 00:03.000\n" + w + " one\n\n00:03.000 --> 00:05.000\n" + w + " two\n";
const SRT = (w) => "1\n00:00:01,000 --> 00:00:03,000\n" + w + " one\n\n2\n00:00:03,000 --> 00:00:05,000\n" + w + " two\n";
const tw = "https://video.twimg.com/amplify_video/111222333/pl/";
const said = (r) => r.posts.filter((p) => p.type === "cues" || p.type === "nocues")
  .map((p) => [p.type, p.nonce, p.videoId, p.trackKind || "", (p.cues || []).map((x) => x.text).join("/"), p.trackId || ""]).pop();

(async () => {
  const master = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio\",URI=\"/amplify_video/111222333/pl/a.m3u8\"\n" +
    "#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=\"subs\",NAME=\"en (auto-generated)\",LANGUAGE=\"en\",URI=\"/amplify_video/111222333/pl/s.m3u8\"\n" +
    "#EXT-X-STREAM-INF:BANDWIDTH=1\n/amplify_video/111222333/pl/v.m3u8\n";
  const X = { poster: "https://pbs.twimg.com/amplify_video_thumb/111222333/img/a.jpg", pageAsks: tw + "m.m3u8" };
  let r = await page("x.com", Object.assign({}, X, { answers: { [tw + "m.m3u8"]: master,
    [tw + "s.m3u8"]: "#EXTM3U\n#EXTINF:5,\n/amplify_video/111222333/pl/s1.vtt\n#EXTINF:5,\n/amplify_video/111222333/pl/s2.vtt\n",
    [tw + "s1.vtt"]: VTT("Lamp"), [tw + "s2.vtt"]: VTT("Lamp") } }));
  eq("X: the playlist's subtitles, a line in two pieces once", said(r),
    ["cues", 7, "111222333", "asr", "Lamp one/Lamp two", "x:111222333:ai|en"]);
  r = await page("x.com", Object.assign({}, X, { answers: { [tw + "m.m3u8"]: master.replace(/#EXT-X-MEDIA:TYPE=SUB.*\n/, "") } }));
  eq("X: none in the playlist", said(r).slice(0, 3), ["nocues", 7, "111222333"]);
  r = await page("x.com", Object.assign({}, X, { answers: { [tw + "m.m3u8"]: master.replace("/amplify_video/111222333/pl/s.m3u8", "https://example.org/s.m3u8") } }));
  eq("X: nothing from another server", said(r).slice(0, 1), ["nocues"]);

  const cdn = "https://video.xx.fbcdn.net/o1/";
  const fb = (extra) => JSON.stringify({ a: [{ b: Object.assign({ id: "1234567890", captions_url: cdn + "es.srt?tok=1", is_live_streaming: false,
    video_available_captions_locales: [
      { locale: "en_US", captions_url: cdn + "en.srt?tok=2", localized_creation_method: "Auto-translated" },
      { locale: "es_ES", captions_url: cdn + "es.srt?tok=3", localized_creation_method: "Auto-generated" }] }, extra || {}) }] });
  const F = { react: { video: { videoFBID: "1234567890" } }, answers: { [cdn + "es.srt?tok=3"]: SRT("Hola"), [cdn + "en.srt?tok=2"]: SRT("Hello") } };
  r = await page("www.facebook.com", Object.assign({ scripts: [fb()], target: "en" }, F));
  eq("Facebook: what is spoken, not Meta's translation", said(r), ["cues", 7, "1234567890", "asr", "Hola one/Hola two", "facebook:1234567890:ai|es-ES"]);
  r = await page("www.facebook.com", Object.assign({ scripts: [fb()], target: "el", learn: "en" }, F));
  eq("Facebook: the language being learned when there is one", said(r)[4], "Hello one/Hello two");
  const q = "https://www.facebook.com/api/graphql/";
  r = await page("www.facebook.com", { react: F.react, target: "en", pageAsks: q, answers: Object.assign({ [q]: "for (;;);" + fb() + "\n{\"x\":1}" }, F.answers) });
  eq("Facebook: from an answer that came later", said(r)[4], "Hola one/Hola two");
  r = await page("www.facebook.com", Object.assign({ scripts: [fb({ is_live_streaming: true })], target: "en" }, F));
  eq("Facebook: a live video", r.posts.some((p) => p.type === "live" && p.live === true), true);
  r = await page("www.facebook.com", { react: F.react, answers: {} });
  eq("Facebook: nothing found", said(r).slice(0, 1), ["nocues"]);

  r = await page("www.instagram.com", { path: "/reel/AbCdEf12345/", answers: {} });
  eq("Instagram: named after the reel", r.vid, "AbCdEf12345.1");
  r = await page("mubi.com", { path: "/en/gr/films/some-film/player", answers: {} });
  eq("MUBI: named after the film", r.vid, "some-film");

  // HBO Max now lives in sites/generic/inject.js
  for (const hboHost of ["play.hbomax.com", "play.max.com"]) {
    const posts = [], listeners = [];
    const u = new URL("https://" + hboHost + "/video/watch/aa-bb/cc-dd");
    const c = world({
      location: { href: u.href, hostname: u.hostname, origin: u.origin, pathname: u.pathname, search: u.search },
      innerWidth: 1280, innerHeight: 720, performance,
      document: { hidden: false, fullscreenElement: null, querySelector: () => null, createElement: () => ({ style: {} }),
        querySelectorAll: () => [] },
      addEventListener: (t, fn) => { if (t === "message") listeners.push(fn); },
      postMessage: (d) => { posts.push(d); },
      fetch: async () => ({ ok: false, status: 404, text: async () => "", clone() { return this; } }),
      XMLHttpRequest: class { open() {} addEventListener() {} },
    });
    const timers = [];
    c.setInterval = (fn, ms) => { const t = setInterval(fn, Math.min(ms, 20)); timers.push(t); return t; };
    c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 50));
    for (const f of ["sites/common/subtext.js", "sites/common/duck.js", "sites/generic/inject.js"]) run(c, f);
    const win = vm.runInContext("window", c);
    for (const fn of listeners) fn({ source: win, origin: u.origin, data: { source: "ytds-content", type: "config", nonce: 7, targetLang: "es", learnLang: "" } });
    await new Promise((res) => setTimeout(res, 150));
    timers.forEach(clearInterval);
    const last = posts.filter((p) => p.type === "nocues").pop();
    eq("HBO Max (" + hboHost + "): named after address and posts nocues",
      last ? [last.videoId, last.type] : null, ["aa-bb/cc-dd", "nocues"]);
  }

  console.log(checks + " checks, " + fails + " failed");
  process.exit(fails ? 1 : 0);
})();
