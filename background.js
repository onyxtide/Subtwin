// background.js: translation service worker
// Routes cross-origin translation requests here so host_permissions apply
// and content scripts never hit page-CORS restrictions.
//
// Three adapters behind one message contract (content.js is engine-agnostic):
//   gtx: key-free Google endpoint, one text per request (the 3.4 behaviour,
//           unchanged: 1.2s spacing, exponential backoff, prefetch shedding)
//   llm: any OpenAI-compatible /chat/completions, user's own key, several
//           sentences per request via the numbered-line protocol
//   deepl: DeepL v2 REST, natively batched, free/pro endpoint from the key
//
// Each adapter owns a LANE: its own pacing gate, backoff state and queues, so a
// rate-limited Google never delays the user's paid endpoint (or vice versa).
// Two priority tiers inside a lane: the sentence being watched (urgent) jumps
// ahead of prefetch. No internal retries for transport errors: a failed request
// is simply re-issued by content.js when its cue is next active.

importScripts("providers.js", "languages.js", "fonts.js", "zhdict.js", "sites/more/list.js");
const PROVIDERS = self.YTDS_PROVIDERS;
const LANGS = self.YTDS_LANGS;

const CACHE = new Map();          // key: `${ns}|${tl}|${text}` -> translated string
const CACHE_MAX = 2000;           // simple LRU-ish cap

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// chrome.storage.session needs Chromium >= 102 (manifest sets that minimum,
// but Chromium forks may lag): degrade to in-memory state without it.
const sessionStore = (chrome.storage && chrome.storage.session) || null;

// ---------------------------------------------------------------------------
// settings mirror
// ---------------------------------------------------------------------------
// The worker needs to know which engine is selected. Keys mirror the popup /
// content DEFAULTS contract; the API key itself lives in storage.local and is
// read per request so it is never held in a long-lived variable.
const cfg = {
  engine: "auto",        // "auto" | "tlang" | "gtx" | "byo"
  byoProvider: "",       // providers.js id
  byoModel: "",
  byoBaseUrl: "",        // custom provider only
  // Read-aloud starts on the browser's own voices: they need no key, so the
  // feature can be tried by pressing one switch instead of opening an account
  // somewhere first. A stored choice always wins over this.
  ttsProvider: "local-speech",
  ttsVoice: "",          // read-aloud voice ("" = the provider's default)
  ttsRegion: "",         // Azure only: the region its key is bound to ("eastus")
  // Which of a provider's platforms this reader is on, keyed by provider id.
  // A handful of providers run two (a China site and a global one) with
  // separate accounts whose keys are not interchangeable. One map covers both
  // panes: a translate id and a read-aloud id never collide. Empty (and any
  // id not in it) means the first site, which is where everyone was before
  // there was a choice.
  byoSiteBy: {},
  // custom-speech only. Its OWN key on purpose: byoBaseUrl already belongs to
  // the translation pane's custom entry, and two editable endpoints sharing
  // one key overwrite each other (the D105 scar).
  ttsBaseUrl: "",
  ttsModelBy: {},        // per-provider speech-model override (settings page)
  // Word Hovering: which voice says a single word. "browser" = this machine's
  // voices, "voice" = the Spoken Captions voice, "own" = its own provider and
  // voice below (the key is the one saved for that provider), "off" = silent.
  hoverSpeak: "browser",
  hoverTtsProvider: "",
  hoverTtsVoice: "",
  // The model picked for each translate provider, by id: what a probe of a
  // provider that is not the active one asks for (resolveByo "asked").
  byoModelBy: {}
};
// What a removed key falls back to (Reset all settings removes keys).
const CFG_DEFAULT = Object.freeze({
  engine: "auto", byoProvider: "", byoModel: "", byoBaseUrl: "",
  ttsProvider: "local-speech", ttsVoice: "", ttsRegion: "", ttsBaseUrl: "",
  hoverSpeak: "browser", hoverTtsProvider: "", hoverTtsVoice: "",
});

const cfgReady = new Promise((resolve) => {
  chrome.storage.sync.get(
    { engine: "auto", backend: "tlang", byoProvider: "", byoModel: "", byoBaseUrl: "",
      ttsProvider: "local-speech", ttsVoice: "", ttsRegion: "", ttsBaseUrl: "",
      ttsModelBy: {}, byoSiteBy: {}, byoModelBy: {},
      hoverSpeak: "browser", hoverTtsProvider: "", hoverTtsVoice: "" },
    (got) => {
      got = got || {};
      // Same read-side migration as content.js: a stored "gtx" backend was a
      // deliberate pre-3.4 choice, everything unknown lands on auto. Never
      // written back: old versions on the same sync profile read "auto" as gtx.
      const e = got.engine;
      cfg.engine = (e === "auto" || e === "tlang" || e === "gtx" || e === "byo")
        ? e
        : (got.backend === "gtx" ? "gtx" : "auto");
      cfg.byoProvider = String(got.byoProvider || "");
      cfg.byoModel = String(got.byoModel || "");
      cfg.byoBaseUrl = String(got.byoBaseUrl || "");
      cfg.ttsProvider = String(got.ttsProvider || "");
      cfg.ttsVoice = String(got.ttsVoice || "");
      cfg.ttsRegion = String(got.ttsRegion || "");
      cfg.ttsBaseUrl = String(got.ttsBaseUrl || "");
      cfg.hoverSpeak = String(got.hoverSpeak || "browser");
      cfg.hoverTtsProvider = String(got.hoverTtsProvider || "");
      cfg.hoverTtsVoice = String(got.hoverTtsVoice || "");
      cfg.ttsModelBy = (got.ttsModelBy && typeof got.ttsModelBy === "object")
        ? got.ttsModelBy : {};
      // Which of a provider's two platforms this reader signed up on. It was
      // in cfgRefresh and in the onChanged mirror but NOT in this first read,
      // so a worker that had just started, which, in MV3, is most of the
      // time: resolved every provider to its first site until the reader
      // happened to change a setting. A key issued on the global platform was
      // then sent to the China host, on the translate side as well as the
      // speech side, and no amount of re-picking the site could fix it.
      cfg.byoSiteBy = (got.byoSiteBy && typeof got.byoSiteBy === "object")
        ? got.byoSiteBy : {};
      cfg.byoModelBy = (got.byoModelBy && typeof got.byoModelBy === "object")
        ? got.byoModelBy : {};
      resolve();
    }
  );
});

// A user-initiated probe (Save-and-test, voice test) answers "does what I
// JUST saved work", so it must read what was saved, not what this worker has
// heard about. The mirror above is fed by storage.onChanged, and the probe
// message can outrun that delivery: the options page writes, then sends, and
// Chrome guarantees no order between the two pipelines. On the losing side
// the probe resolved yesterday's provider/model: the first Save-and-test
// after switching to Ollama asked it for the previous provider's model and
// got a 404 dressed as "接口拒绝了请求" (reported 2026-09-01, every first
// click). One fresh read per probe; playback paths stay on the mirror.
function cfgRefresh() {
  return new Promise((resolve) => {
    chrome.storage.sync.get(
      // Defaults are the DEFAULTS, not the mirror: a key that was removed
      // (Reset all settings, a cleared custom address) reads back as its
      // default, the way the onChanged path treats it. Defaulting to the
      // mirror kept the removed value alive for every probe.
      // engine "" keeps the first read's answer: an unset engine is decided
      // there from the legacy "backend" key, which this read does not repeat.
      Object.assign({}, CFG_DEFAULT, { engine: "", ttsModelBy: {}, byoSiteBy: {}, byoModelBy: {} }),
      (got) => {
        got = got || {};
        for (const k of ["byoProvider", "byoModel", "byoBaseUrl",
          "ttsProvider", "ttsVoice", "ttsRegion", "ttsBaseUrl",
          "hoverSpeak", "hoverTtsProvider", "hoverTtsVoice"]) {
          if (typeof got[k] === "string") cfg[k] = got[k];
        }
        if (got.ttsModelBy && typeof got.ttsModelBy === "object") {
          cfg.ttsModelBy = got.ttsModelBy;
        }
        if (got.byoSiteBy && typeof got.byoSiteBy === "object") {
          cfg.byoSiteBy = got.byoSiteBy;
        }
        if (got.byoModelBy && typeof got.byoModelBy === "object") {
          cfg.byoModelBy = got.byoModelBy;
        }
        if (got.engine === "auto" || got.engine === "tlang" || got.engine === "gtx" || got.engine === "byo") {
          cfg.engine = got.engine;
        }
        resolve();
      }
    );
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync") return;
  // Word readings and cards come from another source now: forget the old ones.
  if ("wordAi" in changes || "byoProvider" in changes || "byoModel" in changes) wordCache.clear();
  let byoChanged = false;
  for (const k of ["engine", "byoProvider", "byoModel", "byoBaseUrl"]) {
    if (!(k in changes)) continue;
    const v = changes[k].newValue;
    cfg[k] = typeof v === "string" ? v : CFG_DEFAULT[k];
    if (k !== "engine") byoChanged = true;
  }
  // Read-aloud settings ride the same listener but must NOT flush the
  // translation lane: a voice change has nothing to do with queued subtitles.
  for (const k of ["ttsProvider", "ttsVoice", "ttsRegion", "ttsBaseUrl",
    "hoverSpeak", "hoverTtsProvider", "hoverTtsVoice"]) {
    if (!(k in changes)) continue;
    const v = changes[k].newValue;
    cfg[k] = typeof v === "string" ? v : CFG_DEFAULT[k];
  }
  if ("byoModelBy" in changes) {
    const v = changes.byoModelBy.newValue;
    cfg.byoModelBy = (v && typeof v === "object") ? v : {};
  }
  if ("ttsModelBy" in changes) {
    const v = changes.ttsModelBy.newValue;
    cfg.ttsModelBy = (v && typeof v === "object") ? v : {};
  }
  // Switching a provider to its other platform changes the address every queued
  // job would go to, so it counts as a target change like the model does, and
  // it must land here rather than waiting for the next worker start, or the
  // reader picks the global site, presses Save and test, and is answered by the
  // China one.
  if ("byoSiteBy" in changes) {
    const v = changes.byoSiteBy.newValue;
    cfg.byoSiteBy = (v && typeof v === "object") ? v : {};
    byoChanged = true;
  }
  // Provider/model/endpoint changed mid-flight: queued jobs were built for the
  // old target and their answers would be attributed to the new one. Drop them;
  // content.js re-requests on its own recue path.
  if (byoChanged || "engine" in changes) flushLane(byoLane, "config changed");
  // "This model cannot keep the export labels" is a fact about one model.
  if (byoChanged) groupedMisses = 0;
});

function keyFor(providerId) {
  return new Promise((resolve) => {
    chrome.storage.local.get({ byoKeys: {} }, (got) => {
      const keys = (got && got.byoKeys) || {};
      resolve(String(keys[providerId] || ""));
    });
  });
}

// Resolve the active BYO target: provider record + endpoint + model + key.
// Throws tagged errors for every "user has not finished setting this up" state
// so the popup can show one honest line instead of a generic failure.
// opts.needModel = false when the caller only needs the endpoint and key (the
// options page listing models has no model picked yet, by definition).
// A short, one-way fingerprint of a key, so the settings page can tell "this
// is the same key as last time" WITHOUT ever holding the key. It deliberately
// never sees key values (it stores only whether one exists), and a cached
// model or voice list has to be voided when the key behind it changes: an
// ElevenLabs or Azure key can be swapped for one with different permissions,
// and the old list would then offer voices this key may not use.
//
// Eight hex characters. Not a security boundary: a fingerprint that collided
// would show a stale list until the next fetch, which is the same outcome as
// having no fingerprint at all.
async function keyFingerprint(key) {
  if (!key) return "";
  try {
    const buf = await crypto.subtle.digest("SHA-256",
      new TextEncoder().encode(String(key)));
    return [...new Uint8Array(buf)].slice(0, 4)
      .map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch (_e) {
    return "";        // no subtle crypto: behave as if unfingerprinted
  }
}

async function resolveByo(opts) {
  // Which provider this is FOR. Normally the one the extension translates with,
  // but the settings page can ask about a provider the user is only looking at
  // - reading its model list is a question about that provider, not a decision
  // to start using it. An id that is not in the registry is ignored rather than
  // trusted: this arrives in a message.
  const asked = opts && opts.provider ? PROVIDERS.get(opts.provider) : null;
  const p = asked || PROVIDERS.get(cfg.byoProvider);
  if (!p) throw tag(new Error("no provider selected"), { noKey: true, code: "noProvider" });

  let baseUrl = p.baseUrl;
  let origin = p.origin;
  // A provider with two platforms answers on the one this reader chose. The
  // default is its first site: where everyone was before there was a choice:
  // so an existing setup keeps working without being asked anything.
  const site = PROVIDERS.siteFor(p, (cfg.byoSiteBy || {})[p.id]);
  if (site) { baseUrl = site.baseUrl || baseUrl; origin = site.origin || origin; }
  if (p.custom) {
    const parsed = PROVIDERS.parseCustomBase(cfg.byoBaseUrl);
    if (!parsed) throw tag(new Error("bad custom base url"), { noKey: true, code: "badBaseUrl" });
    baseUrl = parsed.baseUrl;
    origin = parsed.origin;
  }

  // A key is what the twelve named providers authenticate with; a custom
  // endpoint may not want one at all (Ollama and LM Studio ignore auth), so
  // there an empty key means "send no Authorization header", not "not set up".
  const key = (await keyFor(p.id)) || "";
  if (!key && !p.custom && !p.noKey) {
    throw tag(new Error("no api key"), { noKey: true, code: "noKey" });
  }

  const endpoint = PROVIDERS.endpointFor(p, { baseUrl, key });
  if (p.kind === "deepl") origin = new URL(endpoint).origin;   // free vs pro

  // Named providers must hold their declared host permission. A custom origin
  // may be one the manifest cannot name (a tunnel domain): the grant check
  // would always fail there, while the fetch itself can still succeed under
  // CORS if the server allows this extension, so for custom endpoints a
  // missing grant downgrades from "refuse" to "let the request find out".
  await ensureHostPermission(origin, { soft: !!p.custom });

  const model = (asked
    ? ((cfg.byoModelBy || {})[p.id] || p.defaultModel || "")
    : (cfg.byoModel || p.defaultModel || "")).trim();
  if ((!opts || opts.needModel !== false) && p.kind === "llm" && !model) {
    throw tag(new Error("no model"), { noKey: true, code: "noModel" });
  }
  noteSecret(key);
  return { provider: p, endpoint, origin, model, key };
}

// Host permission is granted from the popup (a user gesture is required, which
// a worker does not have): here we only verify and report. `soft` (custom
// endpoints) turns a missing grant into a pass: those origins may be
// unrequestable by design, and the fetch is still subject to CORS.
async function ensureHostPermission(origin, opts) {
  if (!chrome.permissions || !origin) return;
  let has = false;
  try {
    has = await chrome.permissions.contains({ origins: [origin + "/*"] });
  } catch (_e) {
    return;                       // cannot tell: let the request itself decide
  }
  if (!has && !(opts && opts.soft)) {
    throw tag(new Error("host permission missing"), { noPerm: true, code: "noPerm", origin });
  }
}

function tag(err, props) {
  return Object.assign(err, props || {});
}

// ---------------------------------------------------------------------------
// cache
// ---------------------------------------------------------------------------
// The namespace pins a cached string to the engine (and model) that produced
// it: switching provider must not serve yesterday's Google output as if the
// user's LLM had answered.
function cacheNs() {
  if (cfg.engine !== "byo") return "gtx";
  // The address and the platform belong in here for the same reason the model
  // does: a custom endpoint moved to another server is a different translator,
  // and so is the same provider's other platform: separate accounts, separate
  // answers. Everything already cached was written by the old one.
  // The site as well as the address: a provider with two platforms answers
  // from two separate accounts, and the requests already go to the right one.
  // Leaving it out of the namespace meant switching platform served back what
  // the other one had said.
  return "byo:" + (cfg.byoProvider || "-") + ":" + (cfg.byoModel || "-") +
    ":" + (cfg.byoBaseUrl || "-") +
    ":" + (((cfg.byoSiteBy || {})[cfg.byoProvider]) || "-");
}

function cacheGet(key) {
  if (!CACHE.has(key)) return undefined;
  const v = CACHE.get(key);
  CACHE.delete(key);              // refresh recency
  CACHE.set(key, v);
  return v;
}

function cacheSet(key, val) {
  CACHE.set(key, val);
  if (CACHE.size > CACHE_MAX) {
    const firstKey = CACHE.keys().next().value;   // drop oldest
    CACHE.delete(firstKey);
  }
}

// ---------------------------------------------------------------------------
// lanes
// ---------------------------------------------------------------------------
function makeLane(opts) {
  return {
    id: opts.id,
    minIntervalMs: opts.minIntervalMs,
    backoffBaseMs: opts.backoffBaseMs,
    backoffMaxMs: opts.backoffMaxMs,
    backoffShedMs: opts.backoffShedMs,
    coalesceMs: opts.coalesceMs,       // 0 = send immediately (no batching)
    maxBatch: opts.maxBatch,
    maxBatchChars: opts.maxBatchChars,
    send: opts.send,                   // (texts, targetLang) -> string[]
    // Only one thing can be "the thing happening now" on this lane, so a new
    // urgent job supersedes any urgent job still waiting. True for read-aloud
    // (one line is on screen); false for translation, where several visible
    // cues are legitimately urgent at once.
    singleUrgent: !!opts.singleUrgent,
    // Keep one slot open for the line on screen. The pump sends one request at
    // a time and awaits it inline, so without this a line fetched AHEAD that is
    // already in flight holds the lane: measured at 927ms of extra wait behind
    // a 900ms look-ahead, and the ceiling is the 15s synthesis timeout, by
    // which point the line has been off screen for a dozen seconds. The
    // look-ahead exists to make read-aloud prompt; it must not be what makes it
    // late. The own-key translate lane has it too: its urgent queue still
    // travels as one batch, so several visible cues share a request.
    urgentSlot: !!opts.urgentSlot,
    // Subtitles in neither language of the pair need two answers per line, one
    // into each, and one request carries one target: sent one after the other
    // the second line always came a whole answer late. With this the other
    // language's urgent jobs travel beside the first one's.
    twoTargets: !!opts.twoTargets,
    urgentTarget: "",                  // what the first urgent pump is asking for
    // How far ahead of its pace a line on screen may be sent. What it borrows
    // is added to the next wait, so the pace over time stays minIntervalMs;
    // after a refusal nothing is lent.
    borrowMs: opts.borrowMs || 0,
    persistKey: opts.persistKey || "",
    gateUntil: 0,
    backoffMs: 0,
    // Which backoff episode a request belongs to. With two pumps the lane can
    // have two requests in flight when a provider starts refusing, and both
    // replies are the SAME refusal: without this each one doubles the backoff
    // the other just doubled, and read-aloud stays off twice as long as the
    // provider asked for. A reply whose era is behind the lane's has already
    // been accounted for. Not a timestamp: the gate is re-armed to
    // now + minIntervalMs before every send, so a fast 429 would look like it
    // arrived inside a window that had not started yet.
    era: 0,
    qUrgent: [],
    qNormal: [],
    // One flag per pump. A lane with urgentSlot runs two: they share the rate
    // gate and the backoff, so the pair is still limited to the lane's pace:
    // what they do not share is the wait for each other's request.
    pumping: false,
    pumpingUrgent: false,
    pumpingOther: false,
    pumpingNormal: false
  };
}

// gtx: key-free Google endpoint. Prefetch batches up to 6 single-line cues
// into one request; urgent lines get their own slot and never wait behind
// prefetch or coalescing. Two-target mode lets third-language subtitles fetch
// both languages in parallel.
const gtxLane = makeLane({
  id: "gtx",
  minIntervalMs: 700,
  borrowMs: 1400,
  backoffBaseMs: 2000,
  backoffMaxMs: 60000,
  backoffShedMs: 8000,             // deep backoff: refuse prefetch outright
  coalesceMs: 100,
  maxBatch: 6,
  maxBatchChars: 900,
  persistKey: "ytdsGtxGate",
  urgentSlot: true,
  twoTargets: true,
  send: gtxSendBatch
});

// byo: the user pays per call, so batch. A short coalescing window lets the
// prefetcher's neighbouring sentences ride along in one request; the watched
// sentence never waits for the window.
const byoLane = makeLane({
  id: "byo",
  minIntervalMs: 250,
  backoffBaseMs: 3000,
  backoffMaxMs: 60000,
  backoffShedMs: 10000,
  coalesceMs: 120,
  maxBatch: 8,
  maxBatchChars: 1800,
  persistKey: "ytdsByoGate",
  // The watched line does not wait for a look-ahead batch, a download chunk or
  // a summary already on its way: each of those can take a slow model tens of
  // seconds, and the line would be long gone.
  urgentSlot: true,
  twoTargets: true,
  send: byoSend
});

// tts: one utterance per request, a speech API has no batch, and coalescing a
// line that is about to be spoken is the one delay that cannot be recovered
// from. minIntervalMs is a burst brake rather than a quota pace: what the
// providers actually meter is characters, which the lane cannot see.
//
// This lane is what makes a rate limit mean something on the read-aloud side.
// ttsSynthesize has always tagged a 429 as rateLimited; nothing consumed the
// tag, because synthesis was the one outbound path that never went through
// pump(). So the response to being told "too fast" was to ask again for the
// next line, immediately, and report the silence as a skip.
const ttsLane = makeLane({
  id: "tts",
  minIntervalMs: 120,
  backoffBaseMs: 2000,
  backoffMaxMs: 60000,
  backoffShedMs: 8000,             // deep backoff: refuse the prefetched line
  coalesceMs: 0,
  maxBatch: 1,
  maxBatchChars: Infinity,
  persistKey: "ytdsTtsGate",
  singleUrgent: true,
  urgentSlot: true,
  // Every TTS job carries its own sender: the resolved provider, key and voice
  // are per-request state that the lane's shared (texts, targetLang) signature
  // cannot express. pump() prefers job.send when it is there, so this exists
  // only to fail loudly if a job ever arrives without one.
  send: () => { throw new Error("a tts job must carry its own sender"); }
});

function laneFor() {
  return cfg.engine === "byo" ? byoLane : gtxLane;
}

// Persist only on state TRANSITIONS (enter/deepen/clear backoff): a handful of
// writes per limiting episode. Doubles as the popup's read-only status channel
// (the "rate-limited" line reads ytdsGtxGate).
function persistGate(lane) {
  if (!sessionStore || !lane.persistKey) return;
  try {
    sessionStore.set({
      [lane.persistKey]: { gateUntil: lane.gateUntil, backoffMs: lane.backoffMs, ts: Date.now() }
    });
  } catch (_e) { /* ignore */ }
}

// Rehydrate the rate-limit gates after a service-worker restart, so a backoff
// in progress survives MV3's aggressive worker teardown.
// YouTube's own whole-track translation endpoint rate-limits by machine, not
// by video (measured live 2026-08-26: 429 + a "Sorry..." page, still 429
// twenty-one seconds later on an earlier occasion). inject.js reports the 429;
// what has to be REMEMBERED across videos, tabs and worker restarts lives
// here, shaped like the lanes' gates but with no pump: nothing queues for
// tlang, content.js simply steers new videos to gtx while the gate holds, and
// lets the first video after expiry knock once. Success clears it; another
// 429 doubles it, up to the cap. The floor is minutes because the measured
// window is minutes: seconds-scale backoff just knocks on a shut door.
const tlangGate = {
  persistKey: "ytdsTlangGate",
  gateUntil: 0,
  backoffMs: 0,
  baseMs: 120000,
  maxMs: 30 * 60 * 1000
};
function persistTlangGate() {
  if (!sessionStore) return;
  try {
    sessionStore.set({ [tlangGate.persistKey]: {
      gateUntil: tlangGate.gateUntil, backoffMs: tlangGate.backoffMs, ts: Date.now() } });
  } catch (_e) { /* session store gone: the gate still works for this worker */ }
}
function tlangLimited() {
  const now = Date.now();
  // Two tabs probing at once report the same refusal twice; the second report
  // must not double the window again (the lanes learned this as backoff eras).
  if (now < tlangGate.gateUntil) return tlangGate.gateUntil;
  tlangGate.backoffMs = Math.min(tlangGate.maxMs,
    tlangGate.backoffMs ? tlangGate.backoffMs * 2 : tlangGate.baseMs);
  // 0–25% jitter, so every tab of a browserful does not knock in unison.
  const jitter = 1 + Math.random() * 0.25;
  tlangGate.gateUntil = now + Math.round(tlangGate.backoffMs * jitter);
  persistTlangGate();
  return tlangGate.gateUntil;
}
function tlangCleared() {
  if (!tlangGate.gateUntil && !tlangGate.backoffMs) return;
  tlangGate.gateUntil = 0;
  tlangGate.backoffMs = 0;
  persistTlangGate();
}

const hydrated = sessionStore
  ? sessionStore.get({ ytdsGtxGate: null, ytdsByoGate: null, ytdsTtsGate: null,
      ytdsTlangGate: null }).then((got) => {
      for (const lane of [gtxLane, byoLane, ttsLane]) {
        const g = got && got[lane.persistKey];
        if (!g) continue;
        lane.gateUntil = Number(g.gateUntil) || 0;
        lane.backoffMs = Number(g.backoffMs) || 0;
      }
      const tg = got && got.ytdsTlangGate;
      if (tg) {
        tlangGate.gateUntil = Number(tg.gateUntil) || 0;
        tlangGate.backoffMs = Number(tg.backoffMs) || 0;
      }
    }).catch(() => {})
  : Promise.resolve();

// Surface the last BYO failure for the popup (session-scoped, read-only there).
// On transitions only, the way persistGate has always done it. This is called
// after every batch, success included, and the byo lane spaces batches 250ms
// apart, so a healthy run was writing session storage four times a second and
// waking both the popup and the settings page through onChanged each time, to
// tell them the same thing they already knew.
let lastByoStatus = null;
function noteByoStatus(code) {
  if (!sessionStore) return;
  // The provider is part of the state: the same code against a different
  // provider is different news.
  const now = code ? code + "|" + cfg.byoProvider : "";
  if (now === lastByoStatus) return;
  lastByoStatus = now;
  try {
    sessionStore.set({
      ytdsByoStatus: code ? { code, provider: cfg.byoProvider, ts: Date.now() } : null
    });
  } catch (_e) { /* ignore */ }
}

// `only` scopes the flush to one pump's queue. A lane with two pumps has two
// independent failures: one coming apart says nothing about the other, which is
// still running and will drain its own queue. Rejecting its jobs too would turn
// one pump's crash into lines the other pump was about to speak.
function flushLane(lane, why, only) {
  const jobs = only === "urgent" || only === "other" ? lane.qUrgent.splice(0)
    : only === "normal" ? lane.qNormal.splice(0)
    : lane.qUrgent.splice(0).concat(lane.qNormal.splice(0));
  for (const job of jobs) job.reject(tag(new Error(why || "flushed"), { stale: true }));
}

// Everything still queued for a video the viewer has left is waste: content.js
// throws the answers away anyway (cueEpoch), and on a run of shorts those
// requests are exactly what pushes the free endpoint into rate limiting, which
// the NEXT short then waits out behind a backoff, showing "…" the whole time.
// Export chunks are not playback: they carry noShed, have no "next time the cue
// is active" to be re-asked on, and stay.
function dropPlaybackJobs(lane, why) {
  for (const q of [lane.qUrgent, lane.qNormal]) {
    for (let i = q.length - 1; i >= 0; i--) {
      if (q[i].noShed) continue;
      const [job] = q.splice(i, 1);
      job.reject(tag(new Error(why || "left the video"), { stale: true, code: "stale" }));
    }
  }
}

function laneBackoff(lane) {
  lane.era++;
  lane.backoffMs = lane.backoffMs
    ? Math.min(lane.backoffMs * 2, lane.backoffMaxMs)
    : lane.backoffBaseMs;
  // 0–25% jitter so parallel tabs don't retry in lockstep
  lane.gateUntil = Date.now() + Math.round(lane.backoffMs * (1 + Math.random() * 0.25));
  persistGate(lane);
}
// One-off requests a reader asked for (a word card, a reading, a frame for
// the AI reader) go straight out rather than queue behind the look-ahead,
// but they still answer to the lane's gate: none is sent while it is shut,
// and a rate limit they meet shuts it for everyone, as a queued job's would.
async function laneDirect(lane, fn) {
  await hydrated;
  // A real backoff (the provider said stop) refuses at once. The gate is also
  // set after every ordinary batch, for the lane's 250 ms pacing: that is not
  // a refusal, so wait it out. Refusing there turned a word card or an AI
  // picture read asked just after a translation into "rate limited", and the
  // picture reader then paused for twenty seconds.
  if (lane.backoffMs > 0 && Date.now() < lane.gateUntil) {
    throw tag(new Error(lane.id + " backoff"), { shed: true, code: "limited" });
  }
  for (let wait = lane.gateUntil - Date.now(); wait > 0 && !(lane.backoffMs > 0);
       wait = lane.gateUntil - Date.now()) {
    await sleep(Math.min(wait, lane.minIntervalMs || wait));
  }
  if (lane.backoffMs > 0 && Date.now() < lane.gateUntil) {
    throw tag(new Error(lane.id + " backoff"), { shed: true, code: "limited" });
  }
  const era = lane.era;
  try {
    return await fn();
  } catch (err) {
    if (err && err.rateLimited && era === lane.era) laneBackoff(lane);
    throw err;
  }
}

function enqueue(lane, job) {
  // A job with no text poisons takeBatch (`head.text.length`) rather than
  // failing here, and takeBatch runs OUTSIDE the try that catches a failed
  // request, so the job it had already shifted out was left unsettled forever.
  // The three callers all pass text today; this makes the fourth one's mistake
  // an error the caller sees.
  if (typeof job.text !== "string") {
    job.reject(tag(new Error(lane.id + " job has no text"), { code: "badRequest" }));
    return;
  }
  // Deep backoff: shed prefetch instead of queueing it for a minute, content
  // simply re-requests when the sentence becomes active. The watched sentence
  // (urgent) always queues and goes out the moment the gate opens.
  // job.noShed opts out: an export chunk has no "next time the cue is active"
  // to be re-asked on, so it waits for the gate instead of being dropped.
  if (!job.urgent && !job.noShed &&
      lane.backoffMs >= lane.backoffShedMs && Date.now() < lane.gateUntil) {
    job.reject(tag(new Error(lane.id + " backoff"), { shed: true }));
    return;
  }
  if (job.urgent && lane.singleUrgent) {
    // The line on screen has changed, so the one that was waiting has no cue
    // left to speak for. Without this a backoff turns every passed cue into a
    // paid request nobody hears: pump sits out the gate while the queue grows
    // one urgent job per cue (twenty of them across a 60s backoff) and when
    // the gate opens they all go out, all succeed, all get billed, and every
    // reply is dropped by content's staleness check. Before the lane existed
    // these were 429s the provider refused.
    for (const stale of lane.qUrgent.splice(0)) {
      stale.reject(tag(new Error(lane.id + " superseded"), { stale: true, code: "stale" }));
    }
  }
  (job.urgent ? lane.qUrgent : lane.qNormal).push(job);
  // Each kind wakes its own pump on a lane that keeps a slot for the watched
  // line; everywhere else one pump drains both queues, urgent first.
  pump(lane, lane.urgentSlot ? (job.urgent ? "urgent" : "normal") : "");
  if (lane.twoTargets && job.urgent && lane.pumpingUrgent) pump(lane, "other");
}

// The jobs one pump may take. "other" leaves alone what the first urgent pump
// is on (its language's next lines ride with it, in one request).
function pumpTakes(lane, only) {
  return only === "other" ? (j) => !!lane.urgentTarget && j.targetLang !== lane.urgentTarget : () => true;
}

// Take the next batch: the head job decides the target language (one request
// carries one target), then same-target jobs join it up to the size caps.
// Non-matching jobs stay queued and form the next batch: the head is always
// consumed, so the pump cannot spin.
function takeBatch(lane, only) {
  const queues = only === "urgent" || only === "other" ? [lane.qUrgent]
    : only === "normal" ? [lane.qNormal]
    : [lane.qUrgent, lane.qNormal];
  const mine = pumpTakes(lane, only);
  let head = null;
  for (const q of queues) {
    const at = q.findIndex(mine);
    if (at >= 0) { head = q.splice(at, 1)[0]; break; }
  }
  if (!head) return [];
  const batch = [head];
  // A solo job carries its own sender (aligned mode): one sentence per
  // request, so nothing may ride along with it.
  if (lane.maxBatch <= 1 || head.solo) return batch;
  let chars = head.text.length;
  for (const q of queues) {
    for (let i = 0; i < q.length && batch.length < lane.maxBatch; ) {
      const job = q[i];
      // A solo job may not ride along either. The HEAD decides how the batch
      // goes out (pump calls batch[0].send), so a solo swept in here has its
      // own sender dropped: an aligned request would come back as a flat
      // string instead of {aligned, translated}, and an export chunk as one
      // line instead of its groups. In own-key mode content.js queues both
      // kinds on this queue in the same breath: a single-cue group as a plain
      // translate, a multi-cue group as translateAligned, so the collision is
      // the ordinary case rather than a corner.
      if (job.solo || job.targetLang !== head.targetLang ||
          chars + job.text.length > lane.maxBatchChars) {
        i++;
        continue;
      }
      chars += job.text.length;
      batch.push(job);
      q.splice(i, 1);
    }
  }
  return batch;
}

// `only` is "" on a lane with one pump, and "urgent"/"normal" on a lane that
// keeps a slot for the watched line: see makeLane.
async function pump(lane, only) {
  const flag = only === "urgent" ? "pumpingUrgent"
    : only === "other" ? "pumpingOther"
    : only === "normal" ? "pumpingNormal" : "pumping";
  if (lane[flag]) return;
  lane[flag] = true;
  const pending = () => (only === "urgent" ? lane.qUrgent.length
    : only === "other" ? lane.qUrgent.some(pumpTakes(lane, only))
    : only === "normal" ? lane.qNormal.length
    : lane.qUrgent.length + lane.qNormal.length);
  try {
    await hydrated;
    await cfgReady;
    while (pending()) {
      // A loop, not an if: the other pump may have been asleep on this same
      // deadline, woken first, and armed a new one on its way out.
      const lent = () => (lane.qUrgent.length && !lane.backoffMs ? lane.borrowMs : 0);
      for (let wait = lane.gateUntil - lent() - Date.now(); wait > 0;
           wait = lane.gateUntil - lent() - Date.now()) {
        await sleep(wait);
      }
      // Batching lane, nothing urgent pending: wait briefly for neighbours so
      // prefetch travels in one paid request instead of eight.
      // (With a slot of its own the watched line is not in this queue, so it is
      // neither held up here nor a reason to send the prefetch in crumbs.)
      if (lane.coalesceMs && only !== "urgent" && only !== "other" && (only === "normal" || !lane.qUrgent.length) &&
          lane.qNormal.length < lane.maxBatch) {
        await sleep(lane.coalesceMs);
      }
      const batch = takeBatch(lane, only);
      if (!batch.length) break;
      if (only === "urgent" && lane.twoTargets) {
        lane.urgentTarget = batch[0].targetLang || "";
        if (lane.qUrgent.some(pumpTakes(lane, "other"))) pump(lane, "other");
      }
      lane.gateUntil = Math.max(Date.now(), lane.borrowMs ? lane.gateUntil : 0) + lane.minIntervalMs;
      // Which backoff episode this send belongs to: read before the request and
      // compared after it, so a second reply carrying the SAME refusal does not
      // double a backoff the first one already doubled. Reading a field cannot
      // throw, so it sits out here where the catch below can still see it:
      // and everything between taking the batch and entering the try is now
      // two assignments, neither of which can throw past the handler that
      // settles these jobs.
      const era = lane.era;
      try {
        // The namespace as it stands at the moment this batch goes out. A job's
        // cache key was built when the request was made, and the provider and
        // model are read again inside send(), behind two storage round trips:
        // long enough for the settings page to change them. Whatever comes back
        // was produced by the configuration in force somewhere across that gap,
        // and if the gap moved, no namespace can honestly claim it: the answer
        // is still returned to the caller, it simply is not filed. Serving one
        // model's output under another model's name is precisely what having a
        // namespace is for.
        const nsBefore = cacheNs();
        const outs = batch[0].send
          ? await batch[0].send()
          : await lane.send(batch.map((j) => j.text), batch[0].targetLang, batchContext(batch));
        // Recovered, but only if this reply is news. A request that left
        // before a refusal was recorded says nothing about the state the
        // refusal put the lane in, and with two pumps the look-ahead's 200
        // routinely lands after the watched line's 429. Clearing on it meant
        // the next refusal started from the base instead of doubling, so while
        // anything at all was still succeeding the backoff could never reach
        // backoffShedMs, and shedding look-ahead is the one thing that stops
        // a provider that has said stop from being asked six more times.
        if (lane.backoffMs && era === lane.era) {
          lane.backoffMs = 0;
          persistGate(lane);
        }
        if (lane.id === "byo") noteByoStatus("");
        const nsHeld = cacheNs() === nsBefore;
        batch.forEach((job, i) => {
          const out = (outs && outs[i] !== undefined) ? outs[i] : "";
          // Solo jobs resolve with an object and cache on the content side.
          if (nsHeld && job.cacheKey && typeof out === "string" && out) {
            cacheSet(job.cacheKey, out);
          }
          job.resolve(out);
        });
      } catch (err) {
        // Settle first. Everything below is bookkeeping, and a throw in any of
        // it would leave these jobs held by a promise nobody settles: from
        // the content script's side, the worker simply stops answering.
        for (const job of batch) job.reject(err);
        if (err && err.rateLimited && era === lane.era) laneBackoff(lane);
        if (lane.id === "byo") noteByoStatus((err && err.code) || "failed");
      }
    }
  } catch (err) {
    // The loop itself came apart, not the request inside it. Everything that
    // was already shifted out of the queue is now held by a promise nobody
    // will ever settle, and the caller's sendResponse is never called: from
    // content.js's side the worker simply stopped answering. Rejecting is the
    // only outcome that is better than silence.
    flushLane(lane, "pump failed: " + ((err && err.message) || err), only);
  } finally {
    lane[flag] = false;
    if (only === "urgent") lane.urgentTarget = "";
  }
}

// Awaiting cfgReady is load-bearing: a request arriving while the freshly woken
// worker still has default settings would otherwise be routed to the gtx lane
// and answered by Google while the user is on their own engine.
//
// Awaiting `hydrated` is load-bearing for the same reason, one layer down, and
// it used to happen too late. The backoff a rate limit left behind is written
// to session storage and read back when the worker wakes; the read is a real
// round trip. `enqueue` decides whether to shed a prefetch by looking at that
// backoff, and it ran first, so for the whole of that gap the lane looked
// calm, nothing was shed, and prefetches piled into a queue that could not move
// for another forty seconds. The gate then opened onto a burst, which is the
// behaviour the shedding exists to prevent. A worker is killed after thirty
// seconds idle and a deep backoff outlasts that, so this is the ordinary case
// rather than a corner of one.
async function translate(text, targetLang, urgent, context) {
  await cfgReady;
  await hydrated;
  const lane = laneFor();
  const cacheKey = `${cacheNs()}|${targetLang}|${text}`;
  const cached = cacheGet(cacheKey);
  if (cached !== undefined) return Promise.resolve(cached);  // hits skip the gate
  const ctx = lane === byoLane ? cleanContext(context) : [];
  return new Promise((resolve, reject) =>
    enqueue(lane, { text, targetLang, cacheKey, ctx, urgent: !!urgent, resolve, reject }));
}

// ---------------------------------------------------------------------------
// adapter: gtx (key-free Google endpoint)
// ---------------------------------------------------------------------------
// The endpoint occasionally returns a PARTIAL translation: the leading
// sentences translated, the tail echoed back in the source language. Verified
// transient (the same input translates fully on retry). For CJK targets the
// echo is easy to spot: a large share of latin letters survives in the output.
function looksPartial(out, text, targetLang) {
  if (!/^(zh|ja|ko)/.test(targetLang)) return false;
  const letters = (s) => (s.match(/[A-Za-z]/g) || []).length;
  const inL = letters(text);
  return inL >= 20 && letters(out) >= inL * 0.35;
}

// Unofficial, key-free Google Translate endpoint (same one most free tools use).
// Returns a nested array; translated chunks live at data[0][i][0].
// Rate-limit style statuses mark the error so the pump can grow the backoff; a
// thrown fetch (endpoint unreachable: blocked network, offline) is marked
// netfail so content.js can fall back to YouTube's own translation.
async function gtxFetch(text, targetLang, attempt) {
  const url =
    "https://translate.googleapis.com/translate_a/single" +
    "?client=gtx&sl=auto" +
    "&tl=" + encodeURIComponent(targetLang) +
    "&dt=t&q=" + encodeURIComponent(text);

  let res;
  try {
    // A deadline, like every other outbound call here. Without one, a socket
    // that is accepted and then never answers: how a blocked endpoint usually
    // behaves, as opposed to a refused connection: held the free lane for as
    // long as the operating system took to give up, minutes, with the pump
    // awaiting this one send and the subtitles stuck on "…". The fall back to
    // YouTube's own translation needs an error to fire; none was coming.
    res = await fetch(url, { method: "GET", signal: AbortSignal.timeout(GTX_TIMEOUT_MS) });
  } catch (_e) {
    throw tag(new Error("translate fetch failed"), { netfail: true, code: "netfail" });
  }
  if (res.status === 429 || res.status === 403 || res.status === 503) {
    throw tag(new Error("translate http " + res.status), { rateLimited: true, code: "limited" });
  }
  if (!res.ok) throw new Error("translate http " + res.status);
  const data = await res.json();

  let out = "";
  if (Array.isArray(data) && Array.isArray(data[0])) {
    for (const seg of data[0]) {
      if (seg && typeof seg[0] === "string") out += seg[0];
    }
  }
  out = out.trim();               // an empty 200 is a legal result, NOT a limit
  if (out && !attempt && looksPartial(out, text, targetLang)) {
    // one paced retry; if it is still partial, serve it (honest degrade)
    await sleep(400);
    return gtxFetch(text, targetLang, 1);
  }
  return out;
}

// Batch multiple single-line gtx requests into one newline-joined call. If
// any item already contains newlines (e.g. content.js nativeBatchSend), send
// those individually so internal line structure is preserved. If Google merges
// or drops a line in the reply, recursively halve down to single lines.
async function gtxSendBatch(texts, targetLang) {
  if (texts.length === 1) return [await gtxFetch(texts[0], targetLang)];
  if (texts.some((t) => /[\r\n]/.test(String(t || "")))) {
    const out = [];
    for (const t of texts) out.push(await gtxFetch(t, targetLang));
    return out;
  }
  const clean = texts.map((t) => String(t || "").trim());
  const joined = await gtxFetch(clean.join("\n"), targetLang);
  const parts = String(joined || "").split(/\n/).map((s) => s.trim());
  const mismatch = parts.length !== texts.length ||
    parts.some((p, i) => !p && clean[i].length > 0);
  if (!mismatch) return parts;
  const mid = Math.ceil(texts.length / 2);
  const left = await gtxSendBatch(texts.slice(0, mid), targetLang);
  const right = await gtxSendBatch(texts.slice(mid), targetLang);
  return left.concat(right);
}

// ---------------------------------------------------------------------------
// word readings and word cards for every learning language
// ---------------------------------------------------------------------------
// The same key-free endpoint, asked for its transliteration (dt=rm) and its
// dictionary (dt=bd). The source-side reading sits in data[0] as a segment
// whose fourth field is a string: [null, null, targetReading, sourceReading].
const LANG_CODE_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
const wordCache = new Map();               // "kind|lang|tl|word" -> result
function wordCacheSet(k, v) {
  wordCache.set(k, v);
  if (wordCache.size > 3000) wordCache.delete(wordCache.keys().next().value);
}
async function gtxRaw(text, sl, tl, dts) {
  const url = "https://translate.googleapis.com/translate_a/single?client=gtx" +
    "&sl=" + encodeURIComponent(sl || "auto") + "&tl=" + encodeURIComponent(tl || "en") +
    dts.map((d) => "&dt=" + d).join("") + "&q=" + encodeURIComponent(text);
  let res;
  try {
    res = await fetch(url, { method: "GET", signal: AbortSignal.timeout(GTX_TIMEOUT_MS) });
  } catch (_e) {
    throw tag(new Error("gtx fetch failed"), { netfail: true, code: "netfail" });
  }
  if (!res.ok) throw tag(new Error("gtx http " + res.status), { rateLimited: res.status === 429, code: "limited" });
  return res.json();
}
function gtxSourceReading(data) {
  let out = "";
  if (Array.isArray(data) && Array.isArray(data[0])) {
    for (const seg of data[0]) {
      if (Array.isArray(seg) && seg[0] == null && typeof seg[3] === "string") out += seg[3];
    }
  }
  return out.trim();
}
function gtxTranslation(data) {
  let out = "";
  if (Array.isArray(data) && Array.isArray(data[0])) {
    for (const seg of data[0]) if (Array.isArray(seg) && typeof seg[0] === "string") out += seg[0];
  }
  return out.trim();
}
// data[1]: [[partOfSpeech, [terms…], [[term, [backTranslations…], …], …], base, …], …]
function gtxDictionary(data) {
  const out = [];
  if (!Array.isArray(data) || !Array.isArray(data[1])) return out;
  for (const row of data[1].slice(0, 4)) {
    if (!Array.isArray(row) || typeof row[0] !== "string" || !Array.isArray(row[1])) continue;
    const terms = row[1].filter((x) => typeof x === "string").slice(0, 6);
    if (terms.length) out.push({ pos: row[0], terms });
  }
  return out;
}
// context: the subtitle line the words are in. The AI model reads them in
// it (今日 is kyō in 今日は暑い, konnichi in 今日の日本), and the reading is
// cached for that line only. The free endpoint reads words on their own.
async function romanizeWords(words, lang, context) {
  const sl = LANG_CODE_RE.test(lang) ? lang : "auto";
  const ctx = String(context || "").replace(/[\r\n]+/g, " ").trim().slice(0, 300);
  const useAi = AI_WORDS_OK && await wordsUseAi();
  const ctxKey = ctx && useAi ? "|" + ctxHash(ctx) : "";
  const readings = {};
  const todo = [];
  for (const w of words) {
    const word = String(w || "").replace(/[\r\n]+/g, " ").trim().slice(0, 40);
    if (!word) continue;
    const k = "rm|" + sl + ctxKey + "|" + word;
    if (wordCache.has(k)) { readings[word] = wordCache.get(k); continue; }
    todo.push(word);
  }
  if (!todo.length) return readings;
  if (useAi) {
    const ai = await aiRomanize(todo, sl, ctxKey ? ctx : "").catch(() => null);
    if (ai) {
      for (const w of todo) { const r = noDash(ai[w] || ""); wordCacheSet("rm|" + sl + ctxKey + "|" + w, r); readings[w] = r; }
      return readings;
    }
  }
  // One request for the whole batch: words on their own lines come back as
  // readings on their own lines. When Google merges or splits lines the
  // batch is halved and asked again, down to single words, instead of
  // dropping every word of it.
  async function batch(list) {
    const data = await gtxRaw(list.join("\n"), sl, "en", ["t", "rm"]);
    const lines = gtxSourceReading(data).split(/\n/).map((x) => x.trim());
    const put = (w, r) => {
      // Google hands back the word itself when it has no reading: that is "none".
      const v = r && r !== w ? r : "";
      wordCacheSet("rm|" + sl + "|" + w, v); readings[w] = v;
    };
    if (lines.length === list.length) { list.forEach((w, i) => put(w, lines[i])); return; }
    if (list.length === 1) { put(list[0], lines.join(" ")); return; }
    const mid = Math.ceil(list.length / 2);
    await batch(list.slice(0, mid));
    await batch(list.slice(mid));
  }
  await batch(Array.from(new Set(todo)));
  return readings;
}
async function wordInfo(word, lang, targetLang) {
  const sl = LANG_CODE_RE.test(lang) ? lang : "auto";
  const tl = LANG_CODE_RE.test(targetLang) ? targetLang : "en";
  const k = "wi|" + sl + "|" + tl + "|" + word;
  if (wordCache.has(k)) return wordCache.get(k);
  let info = null;
  if (AI_WORDS_OK && await wordsUseAi()) info = await aiWordInfo(word, sl, tl).catch(() => null);
  if (!info) {
    const data = await gtxRaw(word, sl, tl, ["t", "rm", "bd"]);
    info = { roman: gtxSourceReading(data), tr: gtxTranslation(data), senses: gtxDictionary(data), source: "free" };
  }
  wordCacheSet(k, info);
  return info;
}
// ---- saved word cards (Word Thesaurus, Anki) --------------------------------
// When a word is starred or marked known, the card it had in the player is
// rebuilt here as plain data and kept in storage.local wordCards["l|word"], so
// the Thesaurus and the Anki export show the whole card: senses, each
// character with its components (Chinese, Japanese kanji), the script of each
// part (Japanese), an example and the word's roots.
// Bare "zh" (and zh-Hans, zh-Hant, zh-HK through it) is Chinese too; without
// it the lookup fell through to LANG_NAMES and asked for a section that
// Wiktionary does not have.
const WIKT_SECTION = { zh: "Chinese", "zh-CN": "Chinese", "zh-TW": "Chinese", yue: "Chinese", no: "Norwegian_Bokmål",
  nb: "Norwegian_Bokmål", iw: "Hebrew", he: "Hebrew", fil: "Tagalog" };
function wiktSection(l) {
  if (WIKT_SECTION[l]) return WIKT_SECTION[l];
  const base = String(l || "").split(/[-_]/)[0];
  if (WIKT_SECTION[base]) return WIKT_SECTION[base];
  const n = LANG_NAMES[l] || LANG_NAMES[base] || "";
  return n.replace(/\s*\(.*\)$/, "").trim().replace(/ /g, "_");
}
function htmlText(h) {
  return String(h || "")
    .replace(/<(sup|style|rp)[^>]*>[\s\S]*?<\/\1>/g, "")
    .replace(/<rt[^>]*>([\s\S]*?)<\/rt>/g, "($1)")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/\s+/g, " ").trim();
}
// The Etymology paragraph of the word's own language section on English
// Wiktionary (CC BY-SA). Key-free; the API answers CORS with origin=*.
function wiktEtymology(html, section) {
  const m = new RegExp('<h2 id="' + section.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + '"').exec(html);
  if (!m) return "";
  let rest = html.slice(m.index + 8);
  const next = rest.search(/<h2 id=/);
  if (next >= 0) rest = rest.slice(0, next);
  const out = [];
  const re = /<h[345] id="(?:Etymology(?:_\d+)?|Glyph_origin)"[\s\S]*?(?=<div class="mw-heading|$)/g;
  let e;
  while ((e = re.exec(rest)) && out.length < 2) {
    const ps = [...e[0].matchAll(/<p>([\s\S]*?)<\/p>/g)].map((x) => htmlText(x[1])).filter(Boolean);
    if (ps.length) out.push(ps.join(" "));
  }
  let text = out.join(" ").trim();
  if (text.length > 420) text = text.slice(0, 420).replace(/\s+\S*$/, "") + "…";
  return noDash(text);
}
// One Wiktionary page as HTML ("" when it cannot be had), cached.
// Raw Wiktionary pages are big (often hundreds of KB): they get their own
// small cache instead of the 3000-entry word cache, which only keeps what is
// pulled out of them. A failed fetch is not remembered, so it is tried again.
const wiktPages = new Map();
async function wiktHtml(page) {
  const k = "wh|" + page;
  if (wiktPages.has(k)) return wiktPages.get(k);
  const url = "https://en.wiktionary.org/w/api.php?action=parse&prop=text&format=json&formatversion=2" +
    "&redirects=1&origin=*&page=" + encodeURIComponent(page);
  let html = "";
  try {
    const res = await fetch(url, { headers: { "Api-User-Agent": "Subtwin/" + chrome.runtime.getManifest().version +
      " (https://subtwin.stream)" }, signal: AbortSignal.timeout(8000) });
    if (res.ok) {
      const j = await res.json();
      html = String((j && j.parse && j.parse.text) || "");
    }
  } catch (_e) { /* nothing then */ }
  if (html) {
    wiktPages.set(k, html);
    if (wiktPages.size > 8) wiktPages.delete(wiktPages.keys().next().value);
  }
  return html;
}
async function wiktRoots(word, l) {
  const section = wiktSection(l);
  if (!section) return "";
  const k = "wk|" + l + "|" + word;
  if (wordCache.has(k)) return wordCache.get(k);
  const html = await wiktHtml(word);
  const text = wiktEtymology(html, section);
  if (html) wordCacheSet(k, text);          // a failed fetch is asked again next time
  return text;
}
// The story of one Chinese character (also a kanji): its glyph origin. A
// simplified character's own page only says "see 學", so the traditional
// form's page is read instead; failing both, the Translingual note.
const WIKT_TRAD = /(?:simplified (?:and variant )?form of|Simplified from) ([\u3400-\u9fff\uf900-\ufaff]|[\ud840-\ud87f][\udc00-\udfff])/;
async function charOrigin(ch) {
  const k = "wo|" + ch;
  if (wordCache.has(k)) return wordCache.get(k);
  const html = await wiktHtml(ch);
  let text = wiktEtymology(html, "Chinese");
  const plain = htmlText(html);
  const trad = WIKT_TRAD.exec(plain);
  if (trad && trad[1] !== ch && (!text || /^Simplified from/.test(text))) {
    // "Simplified from 習 (…)" says how, not where from: the story is the
    // traditional form's, so it follows.
    const t2 = wiktEtymology(await wiktHtml(trad[1]), "Chinese");
    if (t2) text = (text ? text.replace(/\s*Not known to have existed prior to that\.?/, "") + " " : "") + trad[1] + ": " + t2;
  }
  if (!text) text = wiktEtymology(html, "Translingual");
  if (text.length > 260) text = text.slice(0, 260).replace(/\s+\S*$/, "") + "…";
  if (html) wordCacheSet(k, text);
  return text;
}
function cardCleanDef(d) {
  return String(d || "").replace(/(?:[^\s|\[\],;]+\|)?([^\s|\[\],;]+)\[[^\]]*\]/g, "$1").trim();
}
function cardSenses(entries, maxReadings, maxDefs) {
  const out = [];
  const common = entries.filter((e) => !e.defs.every((d) => /^surname /i.test(d)));
  for (const e of (common.length ? common : entries).slice(0, maxReadings)) {
    const mw = [], defs = [];
    for (const d of e.defs) {
      if (/^CL:/.test(d)) { mw.push(cardCleanDef(d.slice(3)).replace(/,/g, "、")); continue; }
      if (/^surname /i.test(d) && e.defs.length > 1) continue;
      defs.push(cardCleanDef(d));
    }
    if (!defs.length) continue;
    out.push({ k: e.py, text: defs.slice(0, maxDefs).join("; ") + (defs.length > maxDefs ? "; …" : ""), mw: mw.join("、") });
  }
  return out;
}
const CARD_HAN = /[\u3007\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{3134f}]/u;   // with Extension B-G
function cardScripts(word) {
  const kind = (ch) => /[぀-ゟ]/.test(ch) ? "h" : /[゠-ヿㇰ-ㇿ]/.test(ch) ? "k"
    : CARD_HAN.test(ch) ? "j" : "";
  const out = [];
  for (const ch of word) {
    const k = kind(ch);
    if (out.length && out[out.length - 1].k === k) out[out.length - 1].s += ch;
    else out.push({ s: ch, k });
  }
  return out.filter((x) => x.k).length > 1 || out.some((x) => x.k === "j") ? out : [];
}
// Kanji facts for Japanese cards: KANJIDIC2 (EDRDG, CC BY-SA 4.0) through
// kanjiapi.dev, key-free with CORS. A Chinese dictionary gloss is the wrong
// thing to show for a kanji: this gives its own readings and meanings.
async function kanjiInfo(ch) {
  const k = "kj|" + ch;
  if (wordCache.has(k)) return wordCache.get(k);
  let out = null, answered = false;
  try {
    const res = await fetch("https://kanjiapi.dev/v1/kanji/" + encodeURIComponent(ch), { signal: AbortSignal.timeout(6000) });
    answered = res.ok || res.status === 404;
    if (res.ok) {
      const j = await res.json();
      out = { meanings: (j.meanings || []).slice(0, 3), on: (j.on_readings || []).slice(0, 3),
        kun: (j.kun_readings || []).slice(0, 3), jlpt: j.jlpt || 0, grade: j.grade || 0 };
    }
  } catch (_e) { /* the card keeps its components */ }
  // A timeout or an outage is not "this kanji has no entry": ask again later.
  if (answered) wordCacheSet(k, out);
  return out;
}
// An example sentence for readers without the AI model: Tatoeba (CC BY 2.0
// FR), key-free with CORS. The search is fuzzy, so only sentences that really
// contain the word are kept, the shortest first, translated into my language
// when Tatoeba has it, else English.
const TATOEBA_LANG = { zh: "cmn", "zh-CN": "cmn", "zh-TW": "cmn", yue: "yue", ja: "jpn", ko: "kor", es: "spa", fr: "fra",
  de: "deu", it: "ita", pt: "por", ru: "rus", uk: "ukr", el: "ell", en: "eng", ar: "ara", iw: "heb", he: "heb",
  hi: "hin", th: "tha", vi: "vie", tr: "tur", nl: "nld", pl: "pol", sv: "swe", da: "dan", no: "nob", nb: "nob",
  fi: "fin", cs: "ces", hu: "hun", ro: "ron", bg: "bul", hr: "hrv", sr: "srp", sk: "slk", sl: "slv", lt: "lit",
  lv: "lvs", et: "est", fa: "pes", id: "ind", ms: "zsm", bn: "ben", ta: "tam", te: "tel", mr: "mar", ur: "urd",
  fil: "tgl", sw: "swh", ca: "cat", eu: "eus", is: "isl", af: "afr",
  // Subtwin 1.1 languages, by Tatoeba's own ISO 639-3 codes. A code with no
  // sentences there just yields no example.
  am: "amh", ti: "tir", mt: "mlt", yi: "yid", ji: "yid", ps: "pus", ckb: "ckb", ku: "kmr",
  ug: "uig", sd: "snd", ka: "kat", hy: "hye", ne: "npi", pa: "pan", gu: "guj", kn: "kan",
  ml: "mal", or: "ori", si: "sin", km: "khm", lo: "lao", my: "mya", bo: "bod", mn: "mon",
  kk: "kaz", ky: "kir", tg: "tgk", uz: "uzb", az: "aze", be: "bel", mk: "mkd", la: "lat",
  ha: "hau", yo: "yor", zu: "zul", so: "som", tl: "tgl", in: "ind", nn: "nob" };
function tatoebaCode(l) {
  return TATOEBA_LANG[l] || TATOEBA_LANG[String(l || "").split(/[-_]/)[0]] || "";
}
async function tatoebaExample(word, l, tl) {
  const from = tatoebaCode(l), to = tatoebaCode(tl);
  if (!from) return "";
  const k = "tt|" + l + "|" + tl + "|" + word;
  if (wordCache.has(k)) return wordCache.get(k);
  let ex = "", answered = false;
  try {
    const want = [...new Set([to, "eng"].filter(Boolean))].join(",");
    const url = "https://api.tatoeba.org/unstable/sentences?lang=" + from + "&q=" + encodeURIComponent('"' + word + '"') +
      "&sort=words&limit=30&showtrans:lang=" + want;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    answered = res.ok;
    if (res.ok) {
      const j = await res.json();
      const low = word.toLowerCase();
      const hits = (j.data || []).filter((s) => s && s.text && s.text.length <= 80 &&
        s.text.toLowerCase().includes(low) && (s.translations || []).length);
      const pick = (s) => (s.translations || []).find((x) => x.lang === to) || (s.translations || []).find((x) => x.lang === "eng");
      hits.sort((a, b) => (!!pick(b) && pick(b).lang === to) - (!!pick(a) && pick(a).lang === to) || a.text.length - b.text.length);
      const s = hits.find((x) => pick(x));
      if (s) ex = s.text + " (" + pick(s).text + ")";
    }
  } catch (_e) { /* no example */ }
  ex = noDash(ex);
  if (answered) wordCacheSet(k, ex);
  return ex;
}
// HSK 3.0 level of a Chinese word (vendor/hsk, from complete-hsk-vocabulary,
// MIT): 1 to 6, or 7 for the 7-9 band. Loaded once, on the first card.
// One load, shared: concurrent callers wait for it (an empty Map handed out
// while the file was still loading read as "no level" for good), and a failed
// load is retried next time instead of caching nothing.
let hskPromise = null;
function hskMapReady() {
  if (!hskPromise) {
    hskPromise = (async () => {
      const r = await fetch(chrome.runtime.getURL("vendor/hsk/hsk3.json"));
      if (!r.ok) throw new Error("HTTP " + r.status);
      const j = await r.json();
      const m = new Map();
      for (const lv of Object.keys(j)) {
        for (const w of String(j[lv]).split(" ")) if (w && !m.has(w)) m.set(w, Number(lv));
      }
      return m;
    })();
    hskPromise.catch(() => { hskPromise = null; });
  }
  return hskPromise;
}
async function hskLevel(word) {
  try { return (await hskMapReady()).get(word) || 0; } catch (_e) { return 0; }
}

async function buildWordCard(word, l, tl, py) {
  const base = String(l || "").split(/[-_]/)[0];
  const zh = /^(zh|yue)/.test(l) || (!base && CARD_HAN.test(word));
  // CC-CEDICT reads in Mandarin: for Cantonese its senses and characters
  // help, its pinyin and HSK level do not (the card's reading is Jyutping).
  const mandarin = zh && base !== "yue";
  const card = { v: 1, w: word, l, tl, py: py || "", tr: "", senses: [], chars: [], scripts: [],
    ex: "", roots: "", rootsSrc: "", t: Date.now() };
  const [info, dict, roots] = await Promise.all([
    wordInfo(word, l, tl).catch(() => null),
    (zh || base === "ja") && CARD_HAN.test(word) && self.YTDS_ZHDICT
      ? self.YTDS_ZHDICT.lookup(word).catch(() => null) : null,
    wiktRoots(word, l).catch(() => "")
  ]);
  if (info) {
    card.tr = info.tr && info.tr.toLowerCase() !== word.toLowerCase() ? info.tr : "";
    // Google capitalises a romanization as if it began a sentence ("Xuéxí").
    if (!card.py && info.roman && info.roman !== word) {
      card.py = /[A-Za-z]/.test(word) ? info.roman : info.roman.charAt(0).toLowerCase() + info.roman.slice(1);
    }
    card.ex = info.example || "";
    if (info.roots) { card.roots = info.roots; card.rootsSrc = "ai"; }
    if (!zh) card.senses = (info.senses || []).slice(0, 3).map((s) => ({ k: s.pos, text: s.terms.join(", ") }));
  }
  if (dict) {
    if (zh) card.senses = cardSenses(dict.entries || [], 3, 4).map((sn) => mandarin ? sn : Object.assign(sn, { k: "" }));
  }
  // A word CC-CEDICT does not list (new slang, a name, a split the segmenter
  // made) still has the senses the word lookup found: the card used to come
  // out with none at all.
  if (zh && !card.senses.length && info) {
    card.senses = (info.senses || []).slice(0, 3).map((s) => ({ k: s.pos, text: s.terms.join(", ") }));
    card.sensesNative = !!card.senses.length;
  }
  if (dict) {
    for (const c of dict.chars || []) {
      const cs = cardSenses(c.readings || [], 1, 3)[0];
      const et = c.info && c.info.etym;
      card.chars.push({
        c: c.c,
        // Pinyin and CC-CEDICT glosses are Chinese readings: a kanji keeps
        // its meaning and parts, not a Mandarin sound.
        py: mandarin && cs ? cs.k : "",
        gloss: (cs ? cs.text : (c.info && c.info.def) || "").split("; ").slice(0, 3).join("; "),
        parts: (c.parts || []).map((p) => ({
          c: p.c, gloss: p.def || "",
          role: et && et.type === "pictophonetic" ? (p.c === et.semantic ? "m" : p.c === et.phonetic ? "s" : "") : "",
          py: mandarin ? p.py || "" : ""
        })),
        hint: et && et.hint && et.type !== "pictophonetic" ? et.hint : ""
      });
    }
  }
  if (mandarin) {
    const lv = await hskLevel(word);
    if (lv) card.hsk = lv;
  }
  // Where each character comes from, for memory: Wiktionary's "Glyph origin"
  // (Shuowen Jiezi, oracle-bone and bronze forms, phono-semantic parts). Kept
  // for kanji too: the character's story is the same in Japanese. A one-
  // character word already has it as the word's own roots.
  // …unless the word's roots came from the AI model, which writes about the
  // word, not the glyph: then the single character gets its story here too.
  if (card.chars.length > 1 || (card.chars.length === 1 &&
      (card.chars[0].c !== word || card.rootsSrc === "ai"))) {
    const origins = await Promise.all(card.chars.slice(0, 4).map((c) => charOrigin(c.c).catch(() => "")));
    card.chars.forEach((c, i) => { if (origins[i]) c.origin = origins[i]; });
  }
  if (base === "ja") {
    card.scripts = cardScripts(word);
    // Each kanji with its own on/kun readings and meanings (KANJIDIC2).
    const kj = await Promise.all(card.chars.map((c) => kanjiInfo(c.c).catch(() => null)));
    card.chars.forEach((c, i) => {
      const k = kj[i];
      if (!k) return;
      if (k.meanings.length) c.gloss = k.meanings.join(", ");
      c.py = [k.on.join("、"), k.kun.join("、")].filter(Boolean).join(" · ");
      if (k.jlpt) c.jlpt = k.jlpt;
    });
  }
  // CC-CEDICT, Make Me a Hanzi and KANJIDIC2 write in English: one request
  // turns every gloss of the card into the reader's language. If the lines do
  // not come back one for one, the English stays.
  if (tl && !/^en/.test(tl) && (card.chars.length || (zh && card.senses.length))) {
    const slots = [];
    // Senses from the word lookup are already in the reader's language.
    if (zh && !card.sensesNative) card.senses.forEach((sn) => slots.push([sn, "text"]));
    card.chars.forEach((c) => {
      if (c.gloss) slots.push([c, "gloss"]);
      if (c.hint) slots.push([c, "hint"]);
      if (c.origin) slots.push([c, "origin"]);
      c.parts.forEach((p) => { if (p.gloss) slots.push([p, "gloss"]); });
    });
    // Dictionary register tags ("(bound form)", "(literary)") translate badly
    // word by word; the card drops them in other languages.
    const src = slots.map(([o, k]) => String(o[k]).replace(/\s*\n\s*/g, " ")
      .replace(/\((?:bound form|literary|coll(?:oquial|\.)?|old|archaic|dialect|classical|abbr\.?|Tw|Cantonese|euphemism|slang|loanword|onom\.?)\)\s*/gi, "")
      .replace(/;\s*;/g, ";").trim()
      // "; " between senses: Google turns it into a question mark in Greek
      // (where ";" is one), so the senses travel split by slashes.
      .replace(/\s*;\s*/g, " / "));
    // In batches that fit a GET URL: a four-character word with its parts and
    // origins ran past what the endpoint accepts, and one failed request (or
    // one line that came back merged) used to keep the whole card English.
    // Each batch now stands or falls on its own.
    const batches = [];
    let cur = [], len = 0;
    src.forEach((text, i) => {
      const n = encodeURIComponent(text).length + 3;
      if (cur.length && len + n > 1800) { batches.push(cur); cur = []; len = 0; }
      cur.push(i); len += n;
    });
    if (cur.length) batches.push(cur);
    let anyDone = false;
    for (const b of batches) {
      try {
        const data = await gtxRaw(b.map((i) => src[i]).join("\n"), "en", tl, ["t"]);
        const lines = gtxTranslation(data).split(/\n/).map((x) => noDash(x.trim()));
        if (lines.length === b.length && lines.every(Boolean)) {
          b.forEach((i, j) => { const [o, k] = slots[i]; o[k] = lines[j]; });
          anyDone = true;
        }
      } catch (_e) { /* English glosses are still useful */ }
    }
    if (anyDone) card.glossLang = tl;
  }
  if (!card.ex) {
    card.ex = await tatoebaExample(word, l, tl).catch(() => "");
    if (card.ex) card.exSrc = "tatoeba";
  }
  if (!card.roots && roots) {
    card.roots = roots; card.rootsSrc = "wiktionary";
    // Wiktionary writes in English; the reader gets it in their language.
    if (tl && !/^en/.test(tl)) {
      try {
        const data = await gtxRaw(roots, "en", tl, ["t"]);
        const tx = noDash(gtxTranslation(data));
        if (tx) { card.rootsEn = roots; card.roots = tx; }
      } catch (_e) { /* English is still useful */ }
    }
  }
  return card;
}
async function saveWordCard(word, l, tl, py) {
  const card = await buildWordCard(word, l, tl, py);
  const key = l + "|" + word;
  await vocabLocked(async () => {
    const got = await localGet({ wordCards: {}, knownWords: [], studyInfo: {} });
    // Taken off both lists while the card was being built (a star pressed
    // twice): keep nothing, or the card would stay behind with no word.
    const listed = (got.knownWords || []).indexOf(word) >= 0 ||
      Object.prototype.hasOwnProperty.call(got.studyInfo || {}, word);
    if (!listed) return;
    const cards = (got && got.wordCards) || {};
    cards[key] = card;
    await localSet({ wordCards: cards });
  });
  return card;
}

// ---- vocabulary writes, one at a time ---------------------------------------
// The two word lists (knownWords + knownInfo, studyInfo) and the saved word
// cards are each ONE storage value that several places change: the player
// (hover card buttons), the Word Thesaurus page, and the card builder here.
// Each change was read, modify, write, from wherever it happened, so two of
// them close together lost one: a word marked known right after another was
// gone again, a card built in parallel with another vanished. Every change now
// comes here and runs after the one before it.
let vocabChain = Promise.resolve();
function vocabLocked(fn) {
  const run = vocabChain.then(fn, fn);
  vocabChain = run.catch(() => {});
  return run;
}
function localGet(keys) {
  return new Promise((res) => chrome.storage.local.get(keys, (got) => res(got || {})));
}
function localSet(obj) {
  return new Promise((res, rej) => chrome.storage.local.set(obj, () => {
    const err = chrome.runtime.lastError;
    if (err) rej(new Error(err.message || "storage")); else res();
  }));
}
// ops: [{ list: "known"|"study", word, entry }] where entry null removes the
// word, and merge:true lays the entry over what is stored (keeping its time
// and reading; pyFallback fills a reading only when none is stored).
// cardsDrop: card keys ("l|word") to forget. cardsDropOrphans: forget cards
// of words that are on neither list once the ops are done.
function vocabEdit(ops, opts) {
  opts = opts || {};
  return vocabLocked(async () => {
    const got = await localGet({ knownWords: [], knownInfo: {}, studyInfo: {} });
    let words = Array.isArray(got.knownWords) ? got.knownWords.slice() : [];
    const info = (got.knownInfo && typeof got.knownInfo === "object") ? Object.assign({}, got.knownInfo) : {};
    const study = (got.studyInfo && typeof got.studyInfo === "object") ? Object.assign({}, got.studyInfo) : {};
    const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    for (const op of ops || []) {
      const w = String((op && op.word) || "").slice(0, 80);
      if (!w) continue;
      const box = op.list === "study" ? study : info;
      if (op.ifThere && !has(box, w)) continue;         // practice: never brings a removed word back
      if (op.entry == null) {
        delete box[w];
        if (op.list !== "study") words = words.filter((x) => x !== w);
        continue;
      }
      const prev = has(box, w) ? box[w] : {};
      let next = op.merge
        ? Object.assign({ t: Date.now() }, prev, op.entry, { py: op.entry.py || prev.py || op.pyFallback || "" })
        : Object.assign({}, op.entry);
      if (!next.t) next.t = Date.now();
      box[w] = next;
      if (op.list !== "study" && words.indexOf(w) < 0) words.push(w);
    }
    await localSet({ knownWords: words, knownInfo: info, studyInfo: study });
    const drop = new Set(opts.cardsDrop || []);
    if (drop.size || opts.cardsDropOrphans) {
      const c = await localGet({ wordCards: {} });
      const cards = c.wordCards || {};
      let changed = false;
      for (const k of Object.keys(cards)) {
        const w = cards[k] && cards[k].w;
        if (drop.has(k) || (opts.cardsDropOrphans && w && words.indexOf(w) < 0 && !has(study, w))) {
          delete cards[k]; changed = true;
        }
      }
      if (changed) await localSet({ wordCards: cards });
    }
    return { words: words.length, study: Object.keys(study).length };
  });
}

// Restore from a backup file (Settings > About): the backup's words join the
// lists, never replace them. A word on both sides keeps the newer entry, a
// word known on one side and starred on the other goes where it was put
// last, and a saved card is only taken when there is none here.
function vocabImport(data) {
  return vocabLocked(async () => {
    const got = await localGet({ knownWords: [], knownInfo: {}, studyInfo: {}, wordCards: {} });
    const obj = (x) => (x && typeof x === "object" && !Array.isArray(x)) ? x : {};
    const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    const info = Object.assign({}, obj(got.knownInfo)), study = Object.assign({}, obj(got.studyInfo));
    const words = new Set(Array.isArray(got.knownWords) ? got.knownWords : []);
    const cards = Object.assign({}, obj(got.wordCards));
    const inWords = Array.isArray(data.knownWords) ? data.knownWords : [];
    const inInfo = obj(data.knownInfo), inStudy = obj(data.studyInfo), inCards = obj(data.wordCards);
    const tOf = (e) => (e && +e.t) || 0;
    let added = 0;
    const take = (w, entry, list) => {
      w = String(w || "").slice(0, 80);
      if (!w) return;
      const e = obj(entry);
      const mine = list === "study" ? study : info, other = list === "study" ? info : study;
      if (has(other, w) || (list === "study" && words.has(w))) {
        if (tOf(other[w]) >= tOf(e)) return;               // put on the other list later
        delete other[w];
        if (list === "study") words.delete(w);
      }
      if (has(mine, w) && tOf(mine[w]) >= tOf(e) && (list === "study" || words.has(w))) return;
      if (!has(mine, w) && !(list === "known" && words.has(w))) added++;
      mine[w] = Object.assign({}, e, { t: tOf(e) || Date.now() });
      if (list === "known") words.add(w);
    };
    for (const w of inWords) take(w, inInfo[w] || {}, "known");
    for (const w of Object.keys(inStudy)) take(w, inStudy[w], "study");
    let cardsAdded = 0;
    for (const k of Object.keys(inCards)) {
      if (!has(cards, k) && inCards[k] && typeof inCards[k] === "object") { cards[k] = inCards[k]; cardsAdded++; }
    }
    await localSet({ knownWords: Array.from(words), knownInfo: info, studyInfo: study, wordCards: cards });
    return { added, cardsAdded, words: words.size, study: Object.keys(study).length };
  });
}

// Optional AI for words: when the reader turns "Use my AI model for words" on
// and the translation provider is a chat model, readings and word cards come
// from that model instead of the free endpoint. Any failure falls back to the
// free endpoint, so a word card never stays empty because a key ran out.
const AI_WORDS_OK = true;
async function wordsUseAi() {
  const got = await new Promise((r) => chrome.storage.sync.get({ wordAi: false }, r));
  if (!got || !got.wordAi) return false;
  await cfgRefresh();
  const p = PROVIDERS.get(cfg.byoProvider);
  return !!(p && p.kind === "llm");
}
function romanSystemFor(sl) {
  const lang = LANG_NAMES[sl] || sl;
  return "You give the pronunciation of " + lang + " words in Latin letters, the way a " +
    "learner's dictionary does (pinyin with tone marks for Chinese, Jyutping for Cantonese, " +
    "Hepburn romaji for Japanese, Revised Romanization for Korean, standard scholarly " +
    "transliteration with vowels for Arabic, Hebrew, Persian and the rest).";
}
function ctxHash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + "." + s.length;
}
async function aiRomanize(words, sl, context) {
  const target = await resolveByo({});
  if (target.provider.kind !== "llm") return null;
  const how = context
    ? "- Every word comes from this sentence: " + JSON.stringify(context) + "\n" +
      "- Read each word as it is pronounced IN that sentence (the right reading for its meaning there). Only the reading, no meaning.\n"
    : "- Read each word as it is pronounced in context-free speech. Only the reading, no meaning.\n";
  const messages = [
    { role: "system", content: romanSystemFor(sl) + "\n" +
      "Rules:\n" +
      "- Output exactly " + words.length + " line(s), one per input line, as N|reading\n" +
      how +
      NO_DASH_RULE },
    { role: "user", content: packNumbered(words) }
  ];
  const out = await laneDirect(byoLane, () => llmOnce(words, "", target, { messages }));
  if (!out || out.length !== words.length) return null;
  const map = {};
  words.forEach((w, i) => { map[w] = noDash(String(out[i] || "").trim()); });
  return map;
}
async function aiWordInfo(word, sl, tl) {
  const target = await resolveByo({});
  if (target.provider.kind !== "llm") return null;
  const from = LANG_NAMES[sl] || sl, to = LANG_NAMES[tl] || tl;
  const messages = [
    { role: "system", content: romanSystemFor(sl) + "\n" +
      "For the " + from + " word you get, answer with ONLY a JSON object, no markdown:\n" +
      '{"roman": reading in Latin letters, "tr": the most common meaning in ' + to +
      ' (1 to 4 words), "senses": [{"pos": part of speech in ' + to + ', "terms": [up to 4 meanings in ' +
      to + ']}] (at most 3), "example": one short ' + from + " example sentence with its " + to +
      ' translation in parentheses, "roots": one or two sentences in ' + to + ' on where the word comes ' +
      'from, to help remember it (its Ancient Greek or Katharevousa root for Greek, Latin root for ' +
      'Romance languages, the characters and their components for Chinese and Japanese kanji, the root ' +
      'letters for Arabic and Hebrew), or "" if unsure}\n' + NO_DASH_RULE },
    { role: "user", content: word }
  ];
  const out = await laneDirect(byoLane, () => llmOnce([word], "", target, {
    messages,
    unpack: (raw) => {
      const j = firstJsonObject(raw);
      return j ? [j] : null;
    }
  }));
  const j = out && out[0];
  if (!j || typeof j !== "object") return null;
  const str = (v, n) => noDash(String(v == null ? "" : v)).trim().slice(0, n);
  const senses = Array.isArray(j.senses) ? j.senses.slice(0, 3).map((s) => ({
    pos: str(s && s.pos, 40),
    terms: (Array.isArray(s && s.terms) ? s.terms : []).slice(0, 4).map((x) => str(x, 60)).filter(Boolean)
  })).filter((s) => s.terms.length) : [];
  const info = { roman: str(j.roman, 120), tr: str(j.tr, 120), senses, example: str(j.example, 240),
    roots: str(j.roots, 400), source: "ai" };
  return info.tr || info.roman ? info : null;
}

// ---------------------------------------------------------------------------
// adapter: byo (llm / deepl)
// ---------------------------------------------------------------------------
// Measured on the China-region endpoints (R3-S3): roughly one connection in
// several is dropped at handshake. gtx can shrug that off: content.js re-asks
// when the cue is active, and auto falls back to YouTube's own translation:
// but a BYO request has no fallback and takes a whole sentence (or eight) down
// with it, so one paced retry is worth the call.
// Only a connection that never got through is retried. A request that timed
// out was sent, and the provider may well have done (and billed) the work: a
// second copy would be charged again for an answer nobody waits for any more.
function isTimeout(e) {
  return !!e && (e.name === "TimeoutError" || e.name === "AbortError");
}
async function withNetRetry(run) {
  try {
    return await run();
  } catch (err) {
    if (!err || !err.netfail || err.timedOut) throw err;
    await sleep(600);
    return run();
  }
}

async function byoSend(texts, targetLang, ctx) {
  const t = await resolveByo();
  // DeepL retries per request inside deeplTranslate.
  return t.provider.kind === "deepl"
    ? deeplTranslate(texts, targetLang, t, contextText(ctx) || undefined)
    : withNetRetry(() => llmTranslate(texts, targetLang, t, ctx));
}

// ---------------------------------------------------------------------------
// aligned mode: one sentence in, one line per on-screen fragment out
// ---------------------------------------------------------------------------
// A sentence group is N cues of ONE spoken sentence, glued back together for
// translation quality (ASR cues are fragments with no punctuation, so
// translating them one by one produces nonsense). The cost is that the
// translation line then sits still for the whole group while the original line
// advances cue by cue: the two lines visibly run at different speeds.
//
// Aligned mode gets both: translate the sentence as a whole, then split the
// result back into N lines so each cue has its own. Only the BYO engines can do
// it: an LLM because we write the prompt, DeepL because its API takes a
// `context` string. The key-free gtx endpoint has neither and keeps the group
// behaviour.
// Subtwin shows no em dashes anywhere, model output included: the prompts ask
// for none and noDash() cleans what still slips through (summaries, word cards).
const NO_DASH_RULE = "- Never use em dashes or en dashes as punctuation; use a comma, period, colon or parentheses.";
const EM_DASH = String.fromCharCode(0x2014), EN_DASH = String.fromCharCode(0x2013);
// A run of dashes is one pause, not several: Chinese writes the dash doubled
// (two U+2014 in a row), which used to come out as "他说, , 我来". Between CJK text
// the pause becomes the full-width comma, elsewhere ", ". A dash that opened
// the text is simply dropped.
const DASH_RUN = new RegExp("\\s*(?:[" + EM_DASH + "]+|(?:^|\\s)[" + EN_DASH + "]+(?=\\s))\\s*", "g");
const CJK_CHAR = /[\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
function noDash(text) {
  return String(text == null ? "" : text).replace(DASH_RUN, (m, off, all) => {
    const before = all.slice(0, off).replace(/\s+$/, "");
    const after = all.slice(off + m.length);
    if (!before) return "";
    if (!after.trim()) return "";
    if (/[\uff0c\u3002\uff1b\uff1a\uff01\uff1f\u3001]$/.test(before)) return "";
    if (/[,.;:!?]$/.test(before)) return " ";
    return CJK_CHAR.test(before.slice(-1)) ? "\uff0c" : ", ";
  });
}
// The first complete JSON object in a model's reply. A greedy {…} match ran
// from the first brace to the LAST one, so a reply that added a note with a
// brace in it after the object failed to parse and the card came back empty.
function firstJsonObject(raw) {
  const s = String(raw || "");
  for (let start = s.indexOf("{"); start >= 0; start = s.indexOf("{", start + 1)) {
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < s.length; i++) {
      const ch = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        try {
          const j = JSON.parse(s.slice(start, i + 1));
          if (j && typeof j === "object") return j;
        } catch (_e) { /* not this one */ }
        break;
      }
    }
  }
  return null;
}

// Lines from automatic captions carry hearing slips and thinking sounds; and
// any subtitle's punctuation says who speaks: keep it.
const SOURCE_RULES =
  "- The lines may come from automatic speech recognition: little punctuation, " +
  "the odd misheard word, and thinking sounds such as mm, hmm, uh, um. Translate a " +
  "thinking sound as a natural hesitation in the target language (never as a unit: " +
  "mm is not millimetres) and read an obvious mishearing as what was meant, " +
  "without adding anything that was not said.\n" +
  "- Keep the punctuation that carries meaning: quotation marks around speech, " +
  "a colon that introduces it, question and exclamation marks, so quoted speech " +
  "never blurs with the sentence that reports it.\n";

// Rolling context: the sentences just before the lines being translated, with
// the translations they got, so the model can tell who speaks to whom
// (pronouns, gender, formality) and keeps names and terms as it rendered them
// a moment ago. Sent only to the own-key engines and never translated again:
// an LLM reads it in the prompt, DeepL takes it in its `context` field.
const CTX_MAX_LINES = 3, CTX_MAX_CHARS = 240;
function cleanContext(ctx) {
  if (!Array.isArray(ctx)) return [];
  const one = (v) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, CTX_MAX_CHARS);
  const out = [];
  for (const c of ctx.slice(-CTX_MAX_LINES)) {
    const src = one(c && c.s);
    if (!src) continue;
    const tr = one(c && c.t);
    out.push(tr ? { s: src, t: tr } : { s: src });
  }
  return out;
}
// The context a batch goes out with: the head job's (the oldest line asked
// for), minus anything the batch itself is translating.
function batchContext(batch) {
  const ctx = batch[0] && batch[0].ctx;
  if (!ctx || !ctx.length) return [];
  const asked = new Set(batch.map((j) => j.text));
  return ctx.filter((c) => !asked.has(c.s));
}
function contextBlock(ctx, lang, targetLang) {
  if (!ctx || !ctx.length) return "";
  // An earlier answer in the wrong language must not be shown as the example
  // to follow: a small model then goes on in it.
  ctx = ctx.map((c) => (c.t && !lineHolds(c.t, targetLang) ? { s: c.s } : c));
  return "\nThe lines just before these in the same video, for context only. Never " +
    "translate, repeat or number them. Use them to tell who speaks to whom, to " +
    "settle pronouns, gender and formality, and to keep names and terms as they " +
    "were translated before:\n" +
    ctx.map((c) => "Earlier: " + c.s + (c.t ? "\nIn " + lang + ": " + c.t : "")).join("\n");
}
// The last thing the model reads before the lines. Small models (Gemini
// Flash-Lite and its like) drift into English, or into the language of the
// lines before, when the target is named only once at the top.
function targetRule(lang, strict) {
  return (strict ? "\nIMPORTANT: the last answer was not in " + lang + "." : "") +
    "\nWrite every line in " + lang + " and in no other language, whatever language the input is in.";
}
// Is this answer in the target language, as far as its letters can tell? Only
// what is certain counts: a target with a writing system of its own whose
// letters are missing, or a Latin one answered in Greek, Chinese, Arabic...
// Names stay Latin, so one or two Latin words are never accused.
function lineHolds(text, targetLang) {
  const base = String(targetLang || "").split("-")[0].toLowerCase();
  if (!base || base === "sr") return true;          // Serbian is written both ways
  const own = SUM_SCRIPTS[base] || /\p{Script=Latin}/u;
  const s = String(text || "");
  let mine = 0, latin = 0, other = 0;
  for (const ch of s) {
    if (own.test(ch)) mine++;
    else if (/\p{Script=Latin}/u.test(ch)) latin++;
    else if (/\p{L}/u.test(ch)) other++;
  }
  if (latin < 8 || s.trim().split(/\s+/).length < 3) latin = 0;
  if (other < 4) other = 0;
  return !(latin + other) || mine / (mine + latin + other) >= 0.3;
}

// DeepL's context is plain source text.
function contextText(ctx) {
  return (ctx || []).map((c) => c.s).join(" ");
}

function alignedMessages(texts, targetLang, ctx, strict) {
  const lang = LANG_NAMES[targetLang] || targetLang;
  const n = texts.length;
  const system =
    "You translate video subtitles. The " + n + " numbered lines below are " +
    "consecutive fragments of ONE spoken sentence, split up for on-screen timing.\n" +
    "Translate the sentence as a whole into " + lang + ", then split your " +
    "translation back into exactly " + n + " lines, so line k covers the same " +
    "part of the sentence as fragment k.\n" +
    "Rules:\n" +
    "- Output exactly " + n + " line(s), nothing else, each as N|translation\n" +
    "- Every line must be non-empty. Never merge, split, reorder or drop lines.\n" +
    "- No notes, no markdown. Keep names and numbers as-is. Spoken register.\n" +
    SOURCE_RULES +
    NO_DASH_RULE +
    contextBlock(ctx, lang, targetLang) +
    targetRule(lang, strict);
  return [
    { role: "system", content: system },
    { role: "user", content: packNumbered(texts) }
  ];
}

// Returns the per-fragment lines, or null when the model ignored the shape.
// Deliberately does NOT split-and-retry: halving the sentence would destroy the
// alignment this mode exists for. The caller falls back to one whole line.
async function llmAligned(texts, targetLang, target, ctx) {
  const out = await llmOnce(texts, targetLang, target, { aligned: true, ctx });
  if (!out || lineHolds(out.join(" "), targetLang)) return out;
  // The wrong language: asked once more, without the earlier lines.
  let again = null;
  try { again = await llmOnce(texts, targetLang, target, { aligned: true, strict: true }); } catch (_e) { /* keep the first */ }
  return again && lineHolds(again.join(" "), targetLang) ? again : out;
}

async function byoAlignedSend(texts, targetLang, ctx) {
  const t = await resolveByo();
  if (t.provider.kind === "deepl") {
    // One request: the fragments as the payload, the whole sentence as
    // context, so each line is translated knowing the rest. Retried per
    // request inside deeplTranslate.
    const values = await deeplTranslate(texts, targetLang, t,
      (contextText(ctx) + " " + texts.join(" ")).trim());
    return { aligned: true, values };
  }
  // Each request retried on its own: a dropped connection on the fallback
  // must not send the aligned request (already answered and billed) again.
  const values = await withNetRetry(() => llmAligned(texts, targetLang, t, ctx));
  if (values) return { aligned: true, values };
  const whole = await withNetRetry(() => llmTranslate([texts.join(" ")], targetLang, t, ctx));
  return { aligned: false, translated: whole[0] || "" };
}

// Queued on the byo lane as a solo job so it still respects pacing and backoff.
// Not cached here: the caller owns per-cue caching (the same fragment can mean
// different things in a different sentence).
function translateAligned(texts, targetLang, urgent, context) {
  const ctx = cleanContext(context);
  return cfgReady.then(() => hydrated).then(() => {
    if (cfg.engine !== "byo") return { aligned: false, translated: "" };
    return new Promise((resolve, reject) => enqueue(byoLane, {
      text: texts.join(" "),
      targetLang,
      urgent: !!urgent,
      solo: true,
      cacheKey: "",
      send: () => byoAlignedSend(texts, targetLang, ctx).then((r) => [r]),
      resolve,
      reject
    }));
  });
}

// One list, in languages.js, so adding a language cannot leave the prompt
// saying "translate into zh-CN" or DeepL guessing at a neighbouring target.
const LANG_NAMES = LANGS.englishNames();

// Numbered-line protocol. "|" is the separator on purpose: a tab would be
// mangled into a NUL by parts of our JSON tooling, and models
// reproduce a pipe far more reliably than exotic delimiters.
function packNumbered(texts) {
  return texts.map((s, i) => (i + 1) + "|" + String(s).replace(/\s*\n\s*/g, " ")).join("\n");
}

// Reasoning models that think out loud put it in the answer itself, as a
// <think>...</think> block (DeepSeek R1 and its distills, Qwen3, models served
// through Ollama and OpenRouter). That block is not the answer: without this
// it landed in the subtitles and in video summaries. An unclosed block means
// the answer never came.
function stripThinking(text) {
  let t = String(text || "");
  t = t.replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, "");
  t = t.replace(/^\s*<(think|thinking|reasoning)>[\s\S]*$/i, "");
  return t.trim() ? t.replace(/^\s+/, "") : "";
}

// Returns an array of n translations, or null when the shape is off (missing,
// duplicated, extra or empty lines): the caller then splits and retries.
function unpackNumbered(raw, n) {
  let body = String(raw || "").trim();
  // Models like to wrap answers in a fenced block; unwrap before parsing.
  const fenced = /^```[^\n]*\n([\s\S]*?)\n?```$/.exec(body);
  if (fenced) body = fenced[1];
  const found = new Map();
  for (const line of body.split(/\r?\n/)) {
    const m = /^\s*[>*\-\s]*(\d+)\s*[|｜](.*)$/.exec(line);
    if (!m) continue;
    const id = Number(m[1]);
    // A label outside 1..n is not this batch's answer: the shape is off.
    if (!(id >= 1 && id <= n)) return null;
    // A label seen twice: the model first echoed the numbered input (or a
    // draft) and then answered. The LAST one is the answer; keeping the first
    // showed the original line where its translation belonged.
    found.set(id, m[2].trim());
  }
  if (found.size !== n) return null;
  const out = [];
  for (let i = 1; i <= n; i++) {
    const v = found.get(i);
    if (!v) return null;
    out.push(v);
  }
  return out;
}

// Two-level numbering, "G.K|text": G = sentence, K = fragment inside it. It is
// the numbered protocol plus the sentence boundaries: one request can then
// carry many sentences and still come back split per on-screen cue, which is
// exactly what an SRT file needs (aligned mode does the same thing for a single
// sentence at a time, where latency rules out batching).
function packGrouped(groups) {
  const lines = [];
  groups.forEach((g, gi) => {
    g.forEach((s, k) => {
      lines.push((gi + 1) + "." + (k + 1) + "|" + String(s).replace(/\s*\n\s*/g, " "));
    });
  });
  return lines.join("\n");
}

// Returns the same shape as `groups` (one translation per fragment), or null
// when any label is missing, duplicated, empty or out of range.
function unpackGrouped(raw, groups) {
  let body = String(raw || "").trim();
  const fenced = /^```[^\n]*\n([\s\S]*?)\n?```$/.exec(body);
  if (fenced) body = fenced[1];
  const found = new Map();                        // "g.k" -> translation
  for (const line of body.split(/\r?\n/)) {
    const m = /^\s*[>*\-\s]*(\d+)\s*\.\s*(\d+)\s*[|｜](.*)$/.exec(line);
    if (!m) continue;
    const gi = Number(m[1]), k = Number(m[2]);
    const g = groups[gi - 1];
    if (!g || !(k >= 1 && k <= g.length)) continue;
    const id = gi + "." + k;
    if (found.has(id)) return null;               // duplicate label: shape is off
    found.set(id, m[3].trim());
  }
  const out = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const row = [];
    for (let k = 0; k < groups[gi].length; k++) {
      const v = found.get((gi + 1) + "." + (k + 1));
      if (!v) return null;
      row.push(v);
    }
    out.push(row);
  }
  return out;
}

function llmMessages(texts, targetLang, ctx, strict) {
  const lang = LANG_NAMES[targetLang] || targetLang;
  const system =
    "You translate video subtitles. Translate each numbered input line into " + lang + ".\n" +
    "Rules:\n" +
    "- Output exactly " + texts.length + " line(s), one per input line, nothing else.\n" +
    '- Keep the numbering and the "|" separator: N|translation\n' +
    "- Never merge, split, reorder or drop lines. Never add notes or markdown.\n" +
    "- Keep names, numbers and code as-is. Natural spoken register, no honorific padding.\n" +
    SOURCE_RULES +
    NO_DASH_RULE +
    contextBlock(ctx, lang, targetLang) +
    targetRule(lang, strict);
  return [
    { role: "system", content: system },
    { role: "user", content: packNumbered(texts) }
  ];
}

// Anthropic's Messages API. The named Claude provider declares it; a custom
// endpoint pointed at api.anthropic.com gets it too, because that host's
// OpenAI-compatible layer is the one that refused our requests.
function isAnthropicApi(provider, endpoint) {
  if (provider && provider.protocol === "anthropic") return true;
  try { return /(^|\.)anthropic\.com$/i.test(new URL(endpoint).hostname); } catch (_e) { return false; }
}
// Auth for a chat endpoint. Anthropic takes the key in x-api-key and needs a
// version header; everyone else takes a Bearer token. No key (keyless custom
// endpoint) means no auth header at all: "Bearer " with nothing after it is
// the shape some servers 401 on.
function llmAuthHeaders(target) {
  const extra = target.provider.extraHeaders || {};
  if (isAnthropicApi(target.provider, target.endpoint)) {
    return Object.assign({ "anthropic-version": "2023-06-01" },
      target.key ? { "x-api-key": target.key } : {}, extra);
  }
  return Object.assign(target.key ? { Authorization: "Bearer " + target.key } : {}, extra);
}
// An OpenAI-shaped image part ({type:"image_url", image_url:{url:"data:..."}})
// as an Anthropic image block. Text parts already share a shape.
function anthropicContent(content) {
  if (!Array.isArray(content)) return String(content == null ? "" : content);
  return content.map((part) => {
    const url = part && part.type === "image_url" && part.image_url && part.image_url.url;
    const m = url && /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(url);
    if (m) return { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } };
    return part;
  });
}
// Thinking settings that keep a subtitle call fast on every Claude model the
// list can offer. No temperature: Haiku 5.5 and Sonnet 5.5 answer a 400 to any
// non-default value, and the API is retiring the field on every model.
// Haiku 5.x may switch thinking off. Models from 4.6 on that think by default
// (and refuse "disabled") are kept short with effort low. Older ones (Haiku
// 4.5, Sonnet/Opus 4.5 and before) do not think unless asked and reject effort.
function anthropicThinking(model) {
  const id = String(model || "");
  if (/^claude-haiku-5/.test(id)) return { thinking: { type: "disabled" } };
  const old = /^claude-(?:[23]|instant|(?:haiku|sonnet|opus)-4-5|opus-4-1|(?:sonnet|opus)-4-(?:0|20\d{6}))/.test(id);
  return old ? {} : { output_config: { effort: "low" } };
}
function anthropicBody(model, messages) {
  const system = messages.filter((m) => m.role === "system")
    .map((m) => (typeof m.content === "string" ? m.content : "")).filter(Boolean).join("\n\n");
  const rest = messages.filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role, content: anthropicContent(m.content) }));
  // max_tokens is required here. It is a ceiling, not a spend: thinking (when
  // the model does any) counts against it, so leave room.
  return Object.assign({ model, max_tokens: 8192, messages: rest },
    system ? { system } : {}, anthropicThinking(model));
}
// The answer's text blocks. A refusal is a stop reason, not an error status,
// and a reply cut at max_tokens is half an answer: both get a code of their own.
function anthropicText(data) {
  if (data && data.stop_reason === "refusal") {
    throw tag(new Error("llm refused"), { badShape: true, code: "badShape" });
  }
  const blocks = Array.isArray(data && data.content) ? data.content : null;
  if (!blocks) throw tag(new Error("llm bad shape"), { badShape: true, code: "badShape" });
  return blocks.filter((b) => b && b.type === "text").map((b) => b.text || "").join("");
}

// Request fields a server refused for one model, learned from its own 400s:
// endpoint|model -> { noTemp, effort }. Lives as long as the worker does.
const llmParamFix = new Map();
// OpenAI's reasoning models think before every answer unless told not to:
// seconds per subtitle line, and a 400 for any temperature but 1. GPT-5.1 and
// later (GPT-6 included) take "none"; the first GPT-5 models take "minimal".
// Anything else gets no field at all, and chatFixFor below corrects a guess
// the server disagrees with.
function openAiEffort(model) {
  const id = String(model || "");
  if (/^gpt-(?:5\.\d|6)/.test(id)) return "none";
  if (/^gpt-5(?:-|$)/.test(id)) return "minimal";
  return "";
}
// Most providers' models now think before they answer unless told not to, some
// at the highest level: seconds of waiting (and paid tokens) for a subtitle
// line that needs none. What each one takes to stop, or to think as little as
// it can, per its own documentation (read 2026-12-25):
//   Gemini    ai.google.dev/gemini-api/docs/openai: "none" only on 2.5 Flash;
//             "minimal" on Flash and Flash-Lite 3 to 3.6; 3.8 and 4 take "low"
//   xAI       docs.x.ai, Reasoning: "none" on grok-4.3 only, the later ones
//             default to "high" and go down to "low"
//   DeepSeek  thinking on by default, thinking.type "disabled" turns it off
//   Kimi      K3 defaults to "max" and takes "low"; K2.5 and K2.6 can be
//             switched off; K2.7 Code always thinks
//   GLM       5.3 and later always think and take "low"; 4.5 to 5.2 switch off
//   OpenRouter  reasoning.effort, "none" where the model allows it
// GPT-OSS (on Groq and elsewhere) takes "low". Everything else is left alone,
// and a refusal by name is corrected by chatFixFor below.
function thinkingFor(target) {
  const model = String(target.model || "").toLowerCase().replace(/^models\//, "");
  let host = "";
  try { host = new URL(target.endpoint).hostname; } catch (_e) { /* no endpoint yet */ }
  const at = (h) => host === h || host.endsWith("." + h);
  if (host === "api.openai.com") return { effort: openAiEffort(target.model) };
  if (host === "openrouter.ai") return { effort: /gpt-oss/.test(model) ? "low" : "none" };
  if (/gpt-oss/.test(model)) return { effort: "low" };
  if (host === "generativelanguage.googleapis.com") {
    if (!/^gemini-/.test(model) || /^gemini-[12]\.0/.test(model)) return {};
    if (/^gemini-2\.5/.test(model)) return { effort: /pro/.test(model) ? "low" : "none" };
    return { effort: /^gemini-3(?:\.[0-6])?-flash/.test(model) ? "minimal" : "low" };
  }
  if (host === "api.x.ai") {
    if (/^grok-4\.3/.test(model)) return { effort: "none" };
    return /^grok-(?:[23]|4-)|non-reasoning/.test(model) || !/^grok-/.test(model) ? {} : { effort: "low" };
  }
  if (host === "api.deepseek.com") return { off: true };
  if (at("moonshot.cn") || at("moonshot.ai")) {
    return /^kimi-k3/.test(model) ? { effort: "low" } : /^kimi-k2\.[56](?!.*code)/.test(model) ? { off: true } : {};
  }
  if (at("bigmodel.cn") || at("z.ai")) {
    const v = /^glm-(\d+)(?:\.(\d+))?/.exec(model);
    const n = v ? +v[1] + (+(v[2] || 0)) / 10 : 0;
    return n >= 5.3 ? { effort: "low" } : n >= 4.5 ? { off: true } : {};
  }
  return {};
}
function chatBody(target, messages, fix) {
  const body = { model: target.model, messages, stream: false };
  const think = thinkingFor(target);
  const effort = fix && fix.effort !== undefined ? fix.effort : think.effort;
  if (effort) {
    if (/^https:\/\/openrouter\.ai\//.test(String(target.endpoint || ""))) body.reasoning = { effort };
    else body.reasoning_effort = effort;
  }
  if (think.off && !(fix && fix.noOff)) body.thinking = { type: "disabled" };
  if (!(fix && fix.noTemp)) body.temperature = 0.2;
  return Object.assign(body, target.provider.extraBody || {});
}
// After a 400 that names a field we sent: the request to try instead, or null
// when the refusal is about something else (a wrong model name, a bad key).
// "Unsupported value: 'temperature' does not support 0.2 with this model" is
// the shape OpenAI's reasoning models answer with.
function chatFixFor(detail, body, fix) {
  const d = String(detail || "");
  if (/temperature/i.test(d) && "temperature" in body) {
    return Object.assign({}, fix, { noTemp: true });
  }
  if (/reasoning|thinking/i.test(d)) {
    if (body.thinking) return Object.assign({}, fix, { noOff: true });
    // The next level up, and in the end the server's own default.
    const now = body.reasoning_effort || (body.reasoning && body.reasoning.effort);
    const next = { none: "minimal", minimal: "low", low: "" }[now];
    if (next !== undefined) return Object.assign({}, fix, { effort: next });
  }
  return null;
}

// opts.bareOk   accept a single unnumbered line (single-text calls only)
// opts.aligned  use the fragment-splitting prompt instead of the plain one
// opts.messages override the prompt entirely (export's grouped protocol)
// opts.unpack   override the reply parser to match those messages
// opts.ctx      earlier lines for context (cleanContext shape)
// opts.strict   the answer before this one was in the wrong language: say so
async function llmOnce(texts, targetLang, target, opts) {
  const bareOk = !!(opts && opts.bareOk);
  const ctx = (opts && opts.ctx) || null;
  const messages = (opts && opts.messages) ? opts.messages
    : (opts && opts.aligned) ? alignedMessages(texts, targetLang, ctx, opts.strict)
    : llmMessages(texts, targetLang, ctx, opts && opts.strict);
  const anthropic = isAnthropicApi(target.provider, target.endpoint);
  // extraBody carries provider-specific switches (see providers.js): notably
  // DashScope's enable_thinking:false, worth ~4x on latency.
  const headers = Object.assign({ "Content-Type": "application/json" }, llmAuthHeaders(target));
  const fixKey = target.endpoint + "|" + target.model;

  let res;
  // A server that refuses one field by name (a sampling value a reasoning
  // model will not take, an effort level an older model does not know) gets
  // the same request again without it, and the answer is remembered for this
  // model, so the refusal costs one round trip once, not one per line.
  for (let attempt = 0; ; attempt++) {
    const fix = llmParamFix.get(fixKey) || {};
    const body = anthropic
      ? Object.assign(anthropicBody(target.model, messages), target.provider.extraBody || {})
      : chatBody(target, messages, fix);
    try {
      res = await fetch(target.endpoint + (anthropic ? "/messages" : "/chat/completions"), {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        // Without this a hung socket owns the "Testing…" button, and later the
        // lane, until the worker is killed. The read-aloud side has had it since
        // it shipped; this side had none at all.
        signal: AbortSignal.timeout(BYO_TIMEOUT_MS)
      });
    } catch (e) {
      throw tag(new Error("llm fetch failed"), { netfail: true, timedOut: isTimeout(e), code: "netfail" });
    }
    try {
      await throwForStatus(res, "llm");
      break;
    } catch (err) {
      const next = !anthropic && attempt < 5 && err && err.code === "badRequest"
        ? chatFixFor(err.detail, body, fix) : null;
      if (!next) throw err;
      llmParamFix.set(fixKey, next);
    }
  }

  let data;
  try {
    data = await res.json();
  } catch (_e) {
    // A 200 whose body is a web page is not a model misbehaving: it is a login
    // wall, a captive portal or a challenge page standing where the API should
    // be. Blaming the model sent the reader off to pick a different one, which
    // could never have helped.
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("html") || ct.includes("text/plain")) {
      throw tag(new Error("llm answered with a page, not JSON"),
        { badShape: true, code: "notApi" });
    }
    throw tag(new Error("llm bad json"), { badShape: true, code: "badShape" });
  }
  const choice = !anthropic && data && data.choices && data.choices[0];
  const msg = (choice && choice.message) || null;
  const content = stripThinking(anthropic ? anthropicText(data) : ((msg && msg.content) || ""));
  // A reasoning model can spend the whole answer on its chain of thought and
  // hand back an empty content field. Splitting the batch cannot fix that:
  // it is a model choice, so say which problem it is and stop.
  if (!content.trim() && msg && (msg.reasoning_content || msg.reasoning ||
      /<think(?:ing)?>/i.test(String(msg.content || "")))) {
    throw tag(new Error("llm answered with reasoning only"), {
      badShape: true, code: "reasoning"
    });
  }
  const parsed = (opts && opts.unpack)
    ? opts.unpack(content)
    : unpackNumbered(content, texts.length);
  if (parsed) return parsed;
  // Single line, unnumbered answer: the most common harmless deviation.
  if (bareOk && texts.length === 1) {
    const bare = String(content).replace(/^```[^\n]*\n?|\n?```$/g, "").trim();
    const line = bare.split(/\r?\n/)[0].replace(/^\s*\d+(?:\s*\.\s*\d+)?\s*[|｜]/, "").trim();
    if (line) return [line];
  }
  return null;
}

// Lines that came back in the wrong language are asked for once more, on their
// own and without the earlier lines, and only an answer that holds replaces
// the first: a line of nothing but names is allowed to look foreign.
async function holdToTarget(out, texts, targetLang, target) {
  const bad = out.map((_v, i) => i).filter((i) => !lineHolds(out[i], targetLang));
  if (!bad.length) return out;
  let again = null;
  try {
    again = await llmOnce(bad.map((i) => texts[i]), targetLang, target,
      { bareOk: bad.length === 1, strict: true });
  } catch (_e) { /* the first answer is paid for and stays */ }
  const fixed = out.slice();
  if (again) bad.forEach((i, k) => { if (again[k] && lineHolds(again[k], targetLang)) fixed[i] = again[k]; });
  return fixed;
}

// Shape failure is not a transport failure: halve the batch and retry, down to
// a single line, before giving up. A 200ms gap keeps the split from bursting
// past the lane's pacing.
async function llmTranslate(texts, targetLang, target, ctx) {
  if (!texts.length) return [];
  const out = await llmOnce(texts, targetLang, target, { bareOk: texts.length === 1, ctx });
  if (out) return holdToTarget(out, texts, targetLang, target);
  if (texts.length === 1) {
    throw tag(new Error("llm line shape"), { badShape: true, code: "badShape" });
  }
  const mid = Math.ceil(texts.length / 2);
  const a = await llmTranslate(texts.slice(0, mid), targetLang, target, ctx);
  await sleep(200);
  // The second half follows the first: its context is what was just translated.
  const b = await llmTranslate(texts.slice(mid), targetLang, target,
    tailContext(texts.slice(0, mid).map((x) => [x]), a.map((x) => [x])));
  return a.concat(b);
}

// ---------------------------------------------------------------------------
// export: the whole track, several sentences per request
// ---------------------------------------------------------------------------
// Playback translates one sentence at a time because latency is what matters
// there. A download has no such clock, so the unit becomes a CHUNK of
// consecutive sentences: a 20-minute talk costs a handful of requests instead
// of one per sentence. What it must NOT do is go the whole way and send the
// track in a single call: output caps (4k–8k tokens on most services) and the
// line-count discipline both break down long before that, and one dropped line
// invalidates the entire file.
function exportMessages(groups, targetLang, ctx) {
  const lang = LANG_NAMES[targetLang] || targetLang;
  const n = groups.reduce((sum, g) => sum + g.length, 0);
  const system =
    "You translate video subtitles into " + lang + ".\n" +
    'Each input line is "G.K|text": G is the sentence number, K is the fragment ' +
    "index inside that sentence. Fragments sharing a G are one spoken sentence, " +
    "split up for on-screen timing.\n" +
    "Translate sentence by sentence: read the whole sentence, then split your " +
    "translation back across its fragments so fragment K covers the same part.\n" +
    "Rules:\n" +
    "- Output exactly " + n + " line(s), one per input line, same order, each as G.K|translation\n" +
    "- Repeat every G.K label exactly. Never merge, split, reorder or drop lines.\n" +
    "- Every line must be non-empty. No notes, no markdown.\n" +
    "- Keep names, numbers and code as-is. Natural spoken register.\n" +
    NO_DASH_RULE +
    contextBlock(ctx, lang, targetLang) +
    targetRule(lang);
  return [
    { role: "system", content: system },
    { role: "user", content: packGrouped(groups) }
  ];
}

async function llmOnceGrouped(groups, targetLang, target, ctx) {
  const flat = [];
  for (const g of groups) for (const s of g) flat.push(s);
  return llmOnce(flat, targetLang, target, {
    messages: exportMessages(groups, targetLang, ctx),
    unpack: (content) => unpackGrouped(content, groups)
  });
}

// Asking for the translation of a sentence to be split back into exactly K
// pieces is the one instruction weaker models drop lines on, and the risk
// compounds with the number of sentences in the request: playback only ever
// asks for one at a time. Measured (tests/export-live.js): qwen-flash drops a
// line on 5 of 5 grouped requests of 24 lines, and translates the same 24 lines
// flat without a slip.
//
// So flat numbering is the rung below: one line in, one line out, nothing to
// redistribute. It costs a little quality at fragment boundaries and one extra
// request, which is nothing next to halving the chunk repeatedly.
//
// After two chunks in a row that the model would not label, stop asking: this
// provider evidently cannot do it, and every later chunk would pay the same
// wasted request. Reset when the provider or model changes (below): the next
// one may be fine.
let groupedMisses = 0;
const GROUPED_GIVE_UP = 2;

// The last sentences of a finished piece, as context for the piece after it.
function tailContext(groups, values) {
  return cleanContext(groups.slice(-CTX_MAX_LINES).map((g, k, tail) => {
    const row = values[groups.length - tail.length + k] || [];
    return { s: g.join(" "), t: row.filter(Boolean).join(" ") };
  }));
}

function reshapeLike(values, groups) {
  const out = [];
  let i = 0;
  for (const g of groups) out.push(values.slice(i, (i += g.length)));
  return out;
}

async function llmExport(groups, targetLang, target, ctx) {
  if (!groups.length) return [];
  if (groupedMisses < GROUPED_GIVE_UP) {
    const out = await llmOnceGrouped(groups, targetLang, target, ctx);
    if (out) { groupedMisses = 0; return out; }
    groupedMisses++;
  }
  const flat = [];
  for (const g of groups) for (const s of g) flat.push(s);
  const plain = await llmOnce(flat, targetLang, target, { bareOk: flat.length === 1, ctx });
  if (plain) return reshapeLike(plain, groups);

  // Neither shape held. Halve, but only ever at a SENTENCE boundary (aligned
  // mode refuses to split at all because halving a sentence destroys the
  // alignment it exists for; between sentences it costs nothing but a request).
  // A lone sentence that still fails is given up on: its fragments come back
  // empty and the caller keeps YouTube's line for those cues. One bad sentence
  // must not cost the whole download.
  if (groups.length === 1) return [groups[0].map(() => "")];
  const mid = Math.ceil(groups.length / 2);
  const a = await llmExport(groups.slice(0, mid), targetLang, target, ctx);
  await sleep(200);
  const b = await llmExport(groups.slice(mid), targetLang, target,
    tailContext(groups.slice(0, mid), a));
  return a.concat(b);
}

// DeepL has no prompt to give sentence structure to, but it does take a
// `context` string: send the fragments as the payload and the whole chunk as
// context, so every fragment is translated knowing the sentence around it.
// Its API caps a request at 50 text items, so a larger chunk splits.
const DEEPL_MAX_TEXTS = 50;

async function deeplExport(groups, targetLang, target, ctx) {
  if (!groups.length) return [];
  const flat = [];
  for (const g of groups) for (const s of g) flat.push(s);
  if (flat.length > DEEPL_MAX_TEXTS && groups.length > 1) {
    const mid = Math.ceil(groups.length / 2);
    const a = await deeplExport(groups.slice(0, mid), targetLang, target, ctx);
    await sleep(200);
    const b = await deeplExport(groups.slice(mid), targetLang, target,
      tailContext(groups.slice(0, mid), a));
    return a.concat(b);
  }
  return reshapeLike(await deeplTranslate(flat, targetLang, target,
    (contextText(ctx) + " " + flat.join(" ")).trim()), groups);
}

async function byoExportSend(groups, targetLang, ctx) {
  const t = await resolveByo();
  // DeepL retries per request (an export is several), never the whole chunk.
  return t.provider.kind === "deepl"
    ? deeplExport(groups, targetLang, t, ctx)
    : withNetRetry(() => llmExport(groups, targetLang, t, ctx));
}

// One chunk = one solo job on the byo lane, so a download obeys the same pacing
// and backoff as playback. noShed because there is no second chance: an export
// chunk that is dropped is a hole in the file, not a cue that will be re-asked
// for a second later. Not urgent either: a video playing in the tab keeps
// priority over a download the user is watching a progress line for.
function translateExport(groups, targetLang, context) {
  const ctx = cleanContext(context);
  return cfgReady.then(() => {
    if (cfg.engine !== "byo") {
      throw tag(new Error("export needs an own-key engine"), { code: "noProvider" });
    }
    return new Promise((resolve, reject) => enqueue(byoLane, {
      text: groups.map((g) => g.join(" ")).join(" "),
      targetLang,
      urgent: false,
      solo: true,
      noShed: true,
      cacheKey: "",
      send: () => byoExportSend(groups, targetLang, ctx).then((r) => [r]),
      resolve,
      reject
    }));
  });
}

// ---- video summary ----------------------------------------------------------
// BYO-only: the free endpoints translate, they do not summarize. Every piece
// rides the byo lane exactly like an export chunk: solo, noShed, not urgent:
// so a summary obeys the same pacing and backoff as everything else there.
// The stamps ride IN the text so the model can only anchor chapters to marks
// that really exist; asking it to invent times is how stamps get hallucinated.
function sumLang(targetLang) { return LANG_NAMES[targetLang] || targetLang || "the input language"; }
const SUM_SHAPE =
  "Format, exactly:\n" +
  "TLDR: <one sentence>\n" +
  "@ <stamp> <chapter title>\n" +
  "- <key point>\n" +
  "(3-8 chapters, 1-3 points each; every <stamp> must be copied verbatim from " +
  "the input stamps; no markdown, no preamble, nothing else.)\n" + NO_DASH_RULE;
function sumMapMessages(chunk, targetLang) {
  return [
    { role: "system", content:
      "You take notes on one segment of a video's subtitle track. Input lines " +
      "look like [m:ss] text. Write 3-6 key points in " + sumLang(targetLang) +
      ", each as \"- [m:ss] point\", the stamp copied verbatim from the line " +
      "where the point begins. No preamble, no markdown, nothing else.\n" + NO_DASH_RULE },
    { role: "user", content: chunk }
  ];
}
function sumReduceMessages(notes, targetLang) {
  return [
    { role: "system", content:
      "You merge segment notes of one video into a summary in " +
      sumLang(targetLang) + ".\n" + SUM_SHAPE },
    { role: "user", content: notes.join("\n\n") }
  ];
}
function sumOnceMessages(chunk, targetLang) {
  return [
    { role: "system", content:
      "You summarize a video from its subtitle track. Input lines look like " +
      "[m:ss] text. Answer in " + sumLang(targetLang) + ".\n" + SUM_SHAPE },
    { role: "user", content: chunk }
  ];
}
// DeepL holds a byo slot but has no chat endpoint: a summary cannot go there,
// and saying so beats a 404 dressed up as a connection failure.
async function sumLlm(messages) {
  const target = await resolveByo({});
  if (target.provider.kind !== "llm") {
    throw tag(new Error("summary needs a chat model"), { needLlm: true, code: "needLlm" });
  }
  const out = await llmOnce([""], "", target, {
    messages,
    unpack: (raw) => [String(raw == null ? "" : raw).trim()]
  });
  const text = noDash((out && out[0]) || "");
  // An empty answer is not a summary. It came back as one: the unpacker
  // returns an array, and an array is truthy, so the panel rendered nothing,
  // said nothing, and cached the nothing against the track.
  if (!text.trim()) {
    throw tag(new Error("summary came back empty"), { badShape: true, code: "empty" });
  }
  return text;
}
function summarizeJob(messages, label) {
  return cfgReady.then(() => new Promise((resolve, reject) => enqueue(byoLane, {
    text: label,
    targetLang: "",
    urgent: false,
    solo: true,
    noShed: true,
    cacheKey: "",
    send: () => sumLlm(messages).then((r) => [r]),
    resolve,
    reject
  })));
}

// The prompts name the target language, but a small model summarizing an
// English track happily ignores that for a chunk or two: the panel then
// mixes chapters in two languages (reported 2026-09-01, screenshot: English
// TLDR over a Chinese chapter). For a target written in a script Latin text
// cannot fake, that wrongness is measurable; for Latin targets it is not, and
// the check stays out of the way.
// Serbian is deliberately NOT here, though its Cyrillic is as distinctive as
// Russian's: it is digraphic, Latin is equally official and is what most models
// answer in. Requiring Cyrillic made every Serbian chunk fail the check, pay
// for a retry, come back in Latin again and fall back to the first answer:
// twice the bill, same output, no way for the user to see why. The rule above
// is "a script Latin text cannot fake", and Serbian Latin is not a fake.
const SUM_SCRIPTS = {
  zh: /[\u3400-\u4DBF\u4E00-\u9FFF]/, ja: /[\u3040-\u30FF\u4E00-\u9FFF]/,
  ko: /[\u1100-\u11FF\uAC00-\uD7AF]/, ru: /[\u0400-\u04FF]/,
  uk: /[\u0400-\u04FF]/, bg: /[\u0400-\u04FF]/,
  el: /[\u0370-\u03FF]/, th: /[\u0E00-\u0E7F]/, ar: /[\u0600-\u06FF]/,
  fa: /[\u0600-\u06FF]/, ur: /[\u0600-\u06FF]/, he: /[\u0590-\u05FF]/,
  iw: /[\u0590-\u05FF]/, hi: /[\u0900-\u097F]/, mr: /[\u0900-\u097F]/,
  ne: /[\u0900-\u097F]/, bn: /[\u0980-\u09FF]/, ta: /[\u0B80-\u0BFF]/,
  te: /[\u0C00-\u0C7F]/, kn: /[\u0C80-\u0CFF]/, ml: /[\u0D00-\u0D7F]/,
  gu: /[\u0A80-\u0AFF]/, pa: /[\u0A00-\u0A7F]/, ka: /[\u10A0-\u10FF]/,
  hy: /[\u0530-\u058F]/, km: /[\u1780-\u17FF]/, lo: /[\u0E80-\u0EFF]/,
  my: /[\u1000-\u109F]/, si: /[\u0D80-\u0DFF]/, am: /[\u1200-\u137F]/,
  // The rest of the Subtwin 1.1 languages with a script of their own. Uzbek,
  // Azerbaijani and Kurmanji are written in Latin and stay out.
  ti: /[\u1200-\u137F]/, yi: /[\u0590-\u05FF]/, ps: /[\u0600-\u06FF]/,
  ckb: /[\u0600-\u06FF]/, ug: /[\u0600-\u06FF]/, sd: /[\u0600-\u06FF]/,
  or: /[\u0B00-\u0B7F]/, bo: /[\u0F00-\u0FFF]/, yue: /[\u3400-\u4DBF\u4E00-\u9FFF]/,
  mn: /[\u0400-\u04FF]/, kk: /[\u0400-\u04FF]/, ky: /[\u0400-\u04FF]/,
  tg: /[\u0400-\u04FF]/, be: /[\u0400-\u04FF]/, mk: /[\u0400-\u04FF]/
};
function sumLangHolds(text, targetLang) {
  const re = SUM_SCRIPTS[String(targetLang || "").split("-")[0].toLowerCase()];
  if (!re) return true;                 // Latin-script target: cannot judge
  let expected = 0, latin = 0;
  for (const ch of String(text || "")) {
    if (re.test(ch)) expected++;
    else if (/[A-Za-z]/.test(ch)) latin++;
  }
  // Names, numbers and code legitimately stay Latin (the prompt says so), so
  // the bar is only that the expected script CARRIES the answer. Under 40
  // letters there is not enough text to accuse anyone.
  if (expected + latin < 40) return true;
  return expected / (expected + latin) >= 0.5;
}
// One reinforced retry per failed piece: a second sentence in the system
// prompt, not a new protocol. At most one extra request, and only when a
// non-Latin target came back Latin: the button was pressed for a summary the
// reader can read, and this is the cheapest way to still deliver one.
function sumStrict(messages, targetLang) {
  const note = "\nIMPORTANT: Write the ENTIRE answer in " + sumLang(targetLang) +
    ": translate the content. Only proper names, numbers and code stay as-is.";
  return messages.map((m, i) => (i === 0
    ? { role: m.role, content: m.content + note } : m));
}
async function sumJobChecked(messages, targetLang, label) {
  const first = await summarizeJob(messages, label);
  const text = String(Array.isArray(first) ? (first[0] || "") : (first || ""));
  if (sumLangHolds(text, targetLang)) return text;
  // The retry is a bonus attempt on top of an answer already paid for, so it
  // must not be able to take that answer down with it. Without this catch a
  // 429 on the retry: the likeliest outcome, since summarising fires several
  // calls back to back: rejected all the way out to the message handler and
  // the panel said "summary failed" for a summary that was sitting right here.
  // That was worse than before the language check existed.
  let again;
  try {
    again = await summarizeJob(sumStrict(messages, targetLang), label + " retry");
  } catch (_e) {
    return text;
  }
  const t2 = String(Array.isArray(again) ? (again[0] || "") : (again || ""));
  // A retry that still fails the check does not beat the original: keep the
  // first answer rather than pay for a third attempt.
  return sumLangHolds(t2, targetLang) && t2 ? t2 : text;
}

// DeepL target codes, from the same shared table. Regional variants are
// required for EN and PT; ZH-HANS / ZH-HANT are the two Chinese targets.
// A language with no entry has no DeepL target, and saying so beats silently
// translating into a neighbouring one. Every code here was checked against the
// live /v2/languages list (110 targets, 2026-07-27).
const DEEPL_TARGETS = LANGS.deeplTargets();

// context (optional) is sent along but not translated: DeepL uses it to
// disambiguate short fragments. That is what makes aligned mode possible here.
// DeepL takes at most DEEPL_MAX_TEXTS per request and answers 400 beyond
// that. deeplExport splits between groups, but ONE group (a long run-on in
// aligned mode) can hold more cues than that on its own, so the list goes out
// in slices sharing the same context. Each slice gets its own one retry, so a
// dropped connection on the second slice does not send (and bill) the first
// one again.
async function deeplTranslate(texts, targetLang, target, context) {
  const out = [];
  for (let i = 0; i < texts.length || i === 0; i += DEEPL_MAX_TEXTS) {
    const part = texts.slice(i, i + DEEPL_MAX_TEXTS);
    out.push(...await withNetRetry(() => deeplTranslateOnce(part, targetLang, target, context)));
    if (texts.length <= DEEPL_MAX_TEXTS) break;
  }
  return out;
}
async function deeplTranslateOnce(texts, targetLang, target, context) {
  const tl = DEEPL_TARGETS[targetLang];
  if (!tl) {
    throw tag(new Error("deepl target unsupported"), {
      unsupportedTarget: true, code: "unsupportedTarget"
    });
  }
  const payload = { text: texts, target_lang: tl };
  if (context) payload.context = context;
  let res;
  try {
    res = await fetch(target.endpoint + "/translate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "DeepL-Auth-Key " + target.key
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(BYO_TIMEOUT_MS)
    });
  } catch (e) {
    throw tag(new Error("deepl fetch failed"), { netfail: true, timedOut: isTimeout(e), code: "netfail" });
  }
  await throwForStatus(res, "deepl");

  let data;
  try {
    data = await res.json();
  } catch (_e) {
    throw tag(new Error("deepl bad json"), { badShape: true, code: "badShape" });
  }
  const list = data && data.translations;
  if (!Array.isArray(list) || list.length !== texts.length) {
    throw tag(new Error("deepl bad shape"), { badShape: true, code: "badShape" });
  }
  return list.map((x) => String((x && x.text) || "").trim());
}

// The 200 characters of a provider's error body ride back to the page inside
// the Error message, which is how the popup can say something better than
// "failed". Some providers echo the request back in a 400: headers included:
// and the read-aloud side already has an assertion saying an error text never
// carries a key. The translation side had the same exposure and no such rule.
// Shapes only: nothing here decides whether a string IS a key, it decides that
// a string shaped like one does not get repeated.
// Keys this worker has used lately: an error body that echoes the key back
// (some do, in full or with a prefix no pattern below knows) is cleaned of
// the exact string, whatever its shape.
const liveSecrets = new Set();
function noteSecret(key) {
  key = String(key || "");
  if (key.length < 8) return;
  liveSecrets.delete(key);
  liveSecrets.add(key);
  while (liveSecrets.size > 12) liveSecrets.delete(liveSecrets.values().next().value);
}
function redactSecrets(text) {
  let out = String(text || "");
  for (const k of liveSecrets) out = out.split(k).join("REDACTED");
  return out
    .replace(/\b(sk|xi|AIza)[-_A-Za-z0-9]{12,}/g, "$1-REDACTED")
    // Groq gsk_, xAI xai-, Hugging Face hf_, Replicate r8_, Fish/others: a
    // known prefix and a long tail.
    .replace(/\b(gsk_|xai-|hf_|r8_|pplx-|nvapi-)[-_A-Za-z0-9]{12,}/g, "$1REDACTED")
    // DeepL (a UUID, ":fx" on the free plan) and other UUID-shaped keys.
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(:fx)?\b/gi, "REDACTED")
    // Azure subscription keys: 32 hex characters (or longer base62 ones).
    .replace(/\b[0-9a-f]{32}\b/gi, "REDACTED")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 REDACTED")
    .replace(/\b(api[-_]?key|authorization|x-goog-api-key|xi-api-key|ocp-apim-subscription-key)\b\s*[:=]\s*"?[A-Za-z0-9._~+/=-]{8,}"?/gi,
      "$1: REDACTED");
}

// One place to turn HTTP status into our error vocabulary. Auth problems the
// user must fix are never retried; 429/5xx is the lane's backoff.
//
// 401 and 403 used to share one sentence, "the key was rejected: check that
// it was copied in full". Probed with a deliberately wrong key, every provider
// we ship answers 401: siliconflow, deepseek, openrouter, glm, anthropic. So a
// 403 in the wild is almost never a mistyped key: it is a key that works on
// an account which is not allowed to make this call (no balance, no identity
// check, a model not enabled, a region block, or a local server that has not
// been told to allow us). Merging them cost a real user two rounds of checking
// a key that was never wrong, and cost us the ability to tell from his report
// which of the two he had actually hit.
const NOT_CHAT_RE = /not a chat model|not supported in the v1\/chat\/completions|only supported in v1\/responses|use v1\/completions|does not support (?:chat|the chat)/i;
const KEY_REFUSED_RE = /(incorrect|invalid|wrong|missing|expired|unknown) api[ _-]?key|api[ _-]?key (is |was )?(not valid|not found|invalid|incorrect|expired|missing)|invalid[_ ]api[_ ]?key|API_KEY_INVALID|authentication[_ ]failed/i;
async function throwForStatus(res, who) {
  if (res.ok) return;
  const s = res.status;
  // Read it once, here, and carry it on every error this function throws. The
  // provider almost always says something more useful than our sentence can
  // ("model not found", "please complete real-name verification", "balance
  // insufficient"), and until now we collected that text, redacted it, handed
  // it to the page, and displayed none of it. Keys are stripped by
  // redactSecrets; what is left is the provider's own words.
  const detail = await bodyDetail(res);
  // xAI and Google answer a wrong key with a 400 ("Incorrect API key
  // provided", "API key not valid"): it is the key, not the model name.
  if (s === 401 || (s === 400 && KEY_REFUSED_RE.test(detail))) {
    throw tag(new Error(who + " auth " + s), { authFailed: true, code: "auth", detail: detail });
  }
  if (s === 403) {
    // …unless the body says the money ran out, which some providers dress as a
    // refusal rather than a 402.
    throw tag(new Error(who + " forbidden " + s),
      { authFailed: true, code: creditGone(detail) ? "quota" : "forbidden", detail: detail });
  }
  // 402 Payment Required is exactly that: DeepSeek and OpenRouter both answer
  // it when the balance is gone. It used to fall through to "try again in a
  // moment", which is advice that can never come true.
  if (s === 402) {
    throw tag(new Error(who + " payment " + s),
      { authFailed: true, code: "quota", detail: detail });
  }
  if (s === 429 || s === 456 || s >= 500) {
    // DeepL 456 = quota exhausted for the billing period; treat as limited so
    // the lane stops hammering, and let the popup explain it.
    // A 429 can also be an empty wallet (OpenAI and Gemini both answer it when
    // the free allowance is gone); the read-aloud side has read the body for
    // this since it shipped, and the translate side did not. And a plain 500 or
    // 502 is not a throttle: the lane still backs off, but the reader is told
    // the connection failed rather than promised it will pass.
    const spent = (s === 429 || s === 456) && (s === 456 || creditGone(detail));
    const code = spent ? "quota"
      : (s === 429 || s === 503) ? "limited" : (s >= 500 ? "server" : "limited");
    throw tag(new Error(who + " limited " + s),
      { rateLimited: true, code: code, detail: detail });
  }
  // A transcription, speech or completions-only model picked from the list
  // answers with a sentence about endpoints ("This is not a chat model and
  // thus not supported in the v1/chat/completions endpoint"). It is the model
  // that does not fit, not the address: say that.
  if ((s === 400 || s === 404) && NOT_CHAT_RE.test(detail)) {
    throw tag(new Error(who + " not a chat model " + s), { badRequest: true, code: "notChat", detail: detail });
  }
  throw tag(new Error(who + " http " + s + " " + detail), {
    badRequest: true, code: s === 400 || s === 404 ? "badRequest" : "http", detail: detail
  });
}

// ---------------------------------------------------------------------------
// connection test (popup "test" button)
// ---------------------------------------------------------------------------
// read-aloud (TTS). Synthesis is requested here so the key never leaves the
// worker and host_permissions apply; playback happens in the content script (a
// worker has no audio output).
//
// This block used to say there was deliberately no lane, because the only
// caller was the options page's "save and test". Both halves stopped being
// true: ttsLane is defined with the other two, and content.js asks for a line
// on every cue plus a window of lines ahead of it. ttsTest still bypasses the
// lane: it is a user-initiated probe, not part of the playback stream.
function keyForTts(providerId) {
  return new Promise((resolve) => {
    chrome.storage.local.get({ ttsKeys: {} }, (got) => {
      const keys = (got && got.ttsKeys) || {};
      resolve(String(keys[providerId] || ""));
    });
  });
}

// Same honest-error discipline as resolveByo: every unfinished-setup state has
// its own code, and the message text never contains the key.

// The upper bound on one synthesis request. Deliberately generous: the point
// is to stop a hung socket from owning the "Testing…" button (and, later, the
// lane) until the worker is killed, not to give up on a slow provider.
//
// Below it, a separate one for the free translate endpoint. That one answers
// in well under a second when it answers at all, so its line is "something is
// wrong" rather than a budget: past it, falling
// back to YouTube's own translation beats waiting.
const GTX_TIMEOUT_MS = 12000;
const BYO_TIMEOUT_MS = 45000;   // one translate/chat call; generous, because a
                                // long batch legitimately takes a while
const BYO_LIST_TIMEOUT_MS = 15000;  // asking a provider what models it has
const TTS_TIMEOUT_MS = 15000;   // synthesis AND the three voice-list fetches:
                                // "Fetch more voices" spins forever otherwise

// Which name to put in a Google request for the language being spoken now.
function googleVoiceName(t, lang) {
  const carried = /^([a-z]{2,3}-[A-Z]{2})-/.exec(t.voice);
  if (carried && carried[1] === lang) return t.voice;   // fetched FOR this language
  const short = carried
    ? (t.provider.defaultVoice || (t.provider.voices || [])[0] || "")
    : t.voice;
  return lang + "-Chirp3-HD-" + short;
}
// Kept next to the request that depends on it, so the menus and the request
// cannot drift. What actually keeps them together is narrower than it used to
// say here: the pickers list the family UNFILTERED, and the family is exempt
// from the language question (ttsVoiceAppliesTo), so for those entries the two
// agree by construction. A FETCHED name is the case both sides do check, and
// they check it with the same predicate.

// lang: the target language the line will be READ in. Optional: the two
// callers that have it pass it, and without it the language check below is
// skipped rather than guessed at.
//
// askedProvider: for the settings page's two buttons ONLY. cfg is refreshed by
// a storage.onChanged listener, which is a different async path from the write
// the page just made, so "save, then test" could reach here before cfg had
// caught up, and Preview could reach here having never written at all (the
// provider dropdown does not save on change; the language one does). Both ways
// the worker resolved a DIFFERENT provider from the one on screen, and the
// honest answer it gave for the browser's own engine: "nothing to synthesize"
// - was rendered by the page as "connection failed", for a request that never
// touched the network. Measured on a real machine 2026-08-24.
// The override only picks WHICH provider; the key, host permission and voice
// checks below are unchanged, so naming a provider you have not configured
// gets the real "no key" answer instead of a spurious success.
async function resolveTts(lang, askedProvider, askedVoice) {
  const p = PROVIDERS.tts.get(askedProvider || cfg.ttsProvider);
  if (!p) throw tag(new Error("no tts provider selected"), { noKey: true, code: "noProvider" });
  // The browser's own voices need no key and no host: there is no endpoint of
  // OURS to authorize. That is not the same as "nothing leaves the machine":
  // which is what this used to say, and it is not true of all of them. Chrome
  // also offers its own online voices (localService === false; on a Mac those
  // are the three named "Google …"), and for those the browser sends the line
  // to its own maker. Nothing we can gate: the utterance goes through the Web
  // Speech API, not through us. What we can do is not claim otherwise.
  // The custom server's address is configuration, not registry: parsed the
  // same way (and by the same parser) as the translation pane's custom base.
  let baseUrl = p.baseUrl;
  let origin = p.origin;
  // Same two-platform story as the translate pane: 百炼 answers on its own
  // global host, and Azure China is a separate cloud whose Speech endpoints
  // live on another domain entirely. Only the suffix differs there: the
  // region the reader typed still goes in front of it.
  const ttsSite = PROVIDERS.siteFor(p, (cfg.byoSiteBy || {})[p.id]);
  const hostSuffix = (ttsSite && ttsSite.suffix) || "tts.speech.microsoft.com";
  if (ttsSite) {
    if (ttsSite.baseUrl) baseUrl = ttsSite.baseUrl;
    if (ttsSite.origin) origin = ttsSite.origin;
  }
  if (p.custom) {
    const parsed = PROVIDERS.parseCustomBase(cfg.ttsBaseUrl);
    if (!parsed) throw tag(new Error("bad tts base url"), { noKey: true, code: "badBaseUrl" });
    baseUrl = parsed.baseUrl;
    origin = parsed.origin;
  }
  let key = "";
  if (!p.keyless) {
    key = await keyForTts(p.id);
    // A custom endpoint may not want a key at all (Piper/Kokoro servers ignore
    // auth): there an empty key means "send no Authorization header", the
    // same bargain resolveByo strikes for its custom sibling.
    if (!key && !p.custom) throw tag(new Error("no tts api key"), { noKey: true, code: "noKey" });
    // …and its origin may be one the manifest cannot name (a tunnel domain):
    // soft-check it and let CORS decide, exactly as resolveByo does.
    await ensureHostPermission(origin, { soft: !!p.custom });
  }
  // A voice belongs to ONE provider: "alloy" spliced into Google's naming
  // scheme yields zh-CN-Chirp3-HD-alloy, which is a 400 and reads to the user
  // as "read-aloud is broken". A stored voice that is not in this provider's
  // list is stale: a provider switched somewhere that did not rewrite it, or
  // a voice we stopped listing, so the provider's own default wins. The
  // pickers show that same default, which keeps the UI honest about what is
  // actually being spoken.
  const stored = (askedVoice != null ? String(askedVoice) : (cfg.ttsVoice || "")).trim();
  // "Belongs to this provider" is the built-in family PLUS anything the user
  // fetched for a language on the settings page: otherwise the voice they
  // just picked there would be bounced back to the default by the engine, and
  // the menu would be describing something that never plays. Fetched ids are
  // still shaped like this provider's, which is what the pattern checks.
  // The local engine's voices are whatever this machine has, so the worker
  // cannot vet them: the page that enumerated them is the only authority.
  // "Belongs to this provider" AND "works for the language being read". Both
  // pickers already ask the second question: tts.voiceAppliesTo, and the
  // engine did not, so a voice fetched for Japanese and kept after the target
  // moved to Chinese was spliced straight into the request while both menus
  // showed the family default. The menu said Ava and the speaker said Nanami,
  // reading Chinese. Google was covered by googleVoiceName rebuilding the
  // name; nothing covered Azure. (ElevenLabs is not in this story either way:
  // its ids carry no locale, so the predicate has nothing to read.) And the
  // family a provider SHIPS is exempt: see ttsVoiceAppliesTo for why the
  // first cut of this took Azure's twelve multilingual voices out with it.
  const known = PROVIDERS.tts.voiceOwned(p, stored) &&
    (!lang || PROVIDERS.tts.voiceAppliesTo(p, stored, lang));
  const voice = known ? stored : (p.defaultVoice || (p.voices || [])[0] || "");
  let region = "";
  if (p.needsRegion) {
    // The region is spliced into the request HOST: gate it to a hostname
    // label so a stray value cannot rewrite where the key gets sent.
    region = String(cfg.ttsRegion || "").trim().toLowerCase();
    if (!/^[a-z0-9]{1,42}$/.test(region)) {
      throw tag(new Error("no azure region"), { noKey: true, code: "noRegion" });
    }
  }
  noteSecret(key);
  return { hostSuffix: hostSuffix, provider: p, key, voice, baseUrl,
    model: ((cfg.ttsModelBy || {})[p.id] || p.defaultModel || ""), region };
}



// Qwen-TTS speaks eleven languages, not fifty; anything else is refused the same
// honest way Chirp 3 refuses what it has no voice for.
const QWEN_TTS_LANGS = new Set([
  "zh-CN", "zh-TW", "en", "fr", "de", "ru", "it", "es", "pt", "ja", "ko"
]);

// DashScope streams speech back as base64 PCM segments: 24 kHz, 16-bit,
// mono, with the finished file only offered as a URL on a storage host we
// deliberately do not ask permission for. Wrapping the samples in a WAV header
// here keeps everything on the one origin the user already granted.
function wavFromPcm(pcm, sampleRate) {
  const rate = sampleRate || 24000;
  const out = new Uint8Array(44 + pcm.length);
  const dv = new DataView(out.buffer);
  const ascii = (off, str) => {
    for (let i = 0; i < str.length; i++) out[off + i] = str.charCodeAt(i);
  };
  ascii(0, "RIFF");
  dv.setUint32(4, 36 + pcm.length, true);
  ascii(8, "WAVEfmt ");
  dv.setUint32(16, 16, true);          // PCM header size
  dv.setUint16(20, 1, true);           // format = PCM
  dv.setUint16(22, 1, true);           // mono
  dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * 2, true);    // byte rate (mono, 16-bit)
  dv.setUint16(32, 2, true);           // block align
  dv.setUint16(34, 16, true);          // bits per sample
  ascii(36, "data");
  dv.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

// What the bytes coming out of ttsSynthesize actually are. Everything is mp3
// except Qwen, which arrives as PCM and leaves here wrapped as a WAV.
function ttsMime(provider) {
  return provider && (provider.kind === "qwen-tts" || provider.kind === "gemini-tts")
    ? "audio/wav" : "audio/mpeg";
}

function bytesFromB64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// DashScope answers HTTP 200 and then puts the failure IN the stream: an event
// that is valid JSON and carries code + message instead of audio. Parsing it
// succeeds, so the read used to end with "no audio at all": badShape, which
// carries no rateLimited flag, so the lane never backed off and the look-ahead
// went on firing into a provider that had already said stop. Mapped here onto
// the same vocabulary the HTTP statuses use, so one backend fault gets one
// answer whichever way it arrives.
function qwenBizError(payload) {
  const code = payload && typeof payload.code === "string" ? payload.code : "";
  if (!code) return null;
  let msg = "";
  try { msg = redactSecrets(String(payload.message || "").slice(0, 200)); }
  catch (_e) { /* the code alone is enough to classify */ }
  const err = new Error("qwen " + code + (msg ? " " + msg : ""));
  // The allowance being used up before the rate limit: Throttling.RateQuota is
  // requests-per-second and clears by itself, Throttling.AllocationQuota is the
  // free grant being gone and does not.
  if (/Arrearage|AllocationQuota|InsufficientQuota|QuotaExhausted/i.test(code)) {
    return tag(err, { rateLimited: true, code: "quota" });
  }
  if (/^Throttling|RateLimit|TooManyRequests/i.test(code)) {
    return tag(err, { rateLimited: true, code: "limited" });
  }
  if (/ApiKey|Unauthorized|AccessDenied|Forbidden/i.test(code)) {
    return tag(err, { authFailed: true, code: "auth" });
  }
  return tag(err, { code: "refused" });
}

// Has this provider said "you have run out", rather than "slow down" or "who
// are you"? Both of the two that do it hide it behind a status that means
// something else, and the wording those statuses earn points the reader at a
// fix that does not exist. Bounded and best-effort: the body is only ever used
// to choose between two sentences, so failing to read it costs the better one
// and nothing more.
// Shared by both sides. An exhausted allowance arrives dressed as a rejected
// key or a throttle often enough that reading the body is the only way to tell
// them apart, and the two need opposite words: one says top up, the other says
// wait. The Chinese providers say it in Chinese, and DeepSeek answers 402 with
// "Insufficient Balance": none of which the English-only pattern matched.
function creditGone(body) {
  return /insufficient[_ ]?(quota|balance|credits?|funds)|quota[_ ]?exceeded|exceeded your current quota|out of credits?|arrears|余额不足|额度.{0,4}(不足|用完|耗尽)|欠费/i
    .test(String(body || ""));
}

// The body, once, safe to show: secrets stripped, length capped, and the JSON
// scaffolding peeled off so the line reads as a sentence rather than a dump.
async function bodyDetail(res) {
  let body = "";
  try { body = String(await res.text()).slice(0, 600); } catch (_e) { return ""; }
  let msg = "";
  try {
    const j = JSON.parse(body);
    const e = j && (j.error || j.err || j);
    // xAI sends the sentence itself as `error`, not an object holding one.
    msg = typeof e === "string" ? e
      : String((e && (e.message || e.msg)) || j.message || j.msg || "");
  } catch (_e) { /* not JSON: fall back to the raw text */ }
  return redactSecrets((msg || body).replace(/\s+/g, " ").trim()).slice(0, 200);
}

async function outOfCredit(res) {
  return creditGone(await bodyDetail(res));
}

// One more try for a connection that failed outright, the way the translate
// side has treated a dropped connection since withNetRetry was written: a
// blink of the network used to cost a whole line. Deliberately narrower than
// that one: a timeout has already spent fifteen seconds and the line it was
// for is long past, and anything the provider actually ANSWERED: a refusal, a
// throttle, an exhausted allowance: is not made truer by asking again, while
// every ask costs the user money.
async function withTtsRetry(run) {
  try {
    return await run();
  } catch (err) {
    if (!err || !err.netfail || err.timedOut) throw err;
    await sleep(600);
    return run();
  }
}

// The status rule for every read-aloud request: synthesis and voice list
// alike. It is deliberately not the shared throwForStatus: that one is the
// translate side's and calls every 5xx a rate limit. Having two rules behind
// two buttons of the same card meant one backend fault got two explanations,
// depending on whether the user pressed test or fetch voices.
async function ttsThrowForStatus(res) {
  // A 2xx answer IS the payload: the JSON that carries audioContent, the mp3
  // bytes, or the SSE stream, and the caller reads it next. Reading the body
  // HERE for a detail string that is only ever used inside a thrown error
  // consumes the stream, and every SUCCESSFUL synthesis then came back empty:
  // google-tts as noAudio (res.json() on a spent body), qwen-tts as a locked
  // stream ("connection failed"), the arrayBuffer providers as noAudio. A 2xx
  // never throws from here, so there is nothing to explain: leave the body be.
  if (res.ok) return;
  // Read once, carry on everything thrown from here: the provider's own
  // sentence is usually the specific half. Google answers 403 with "Cloud
  // Text-to-Speech API has not been used in project … Enable it by visiting",
  // which is the entire fix, and this side used to drop it and say "the key
  // was rejected (401): check that it was copied in full" instead. Our own
  // guide already told the reader that a 403 here means the API is not
  // switched on; the product contradicted the guide.
  const detail = await bodyDetail(res);
  if (res.status === 401 || (res.status === 400 && KEY_REFUSED_RE.test(detail))) {
    throw tag(new Error("tts auth " + res.status),
      creditGone(detail) ? { rateLimited: true, code: "quota", detail: detail }
                         : { code: "auth", detail: detail });
  }
  if (res.status === 403) {
    // Same split the translate side makes: every speech provider answers 401
    // to a key that is simply wrong, so a 403 is a key that works on an
    // account that may not make this call: an API not enabled, an unpaid
    // balance, a region.
    throw tag(new Error("tts forbidden 403"),
      { code: creditGone(detail) ? "quota" : "forbidden", detail: detail });
  }
  if (res.status === 429 || res.status >= 500) {
    // Both mean "back off", but they do not mean the same thing to the reader.
    // 429, and Azure's documented 503, get the rate-limit wording; a plain 500
    // or 502 falls through to errorKey's default, "Connection failed. Try
    // again in a moment.", which is the truth. What none of them may be is
    // badRequest: that text sends the user off to check a model name and a
    // base URL that are perfectly fine.
    const throttled = res.status === 429 || res.status === 503;
    // …and the other way round: OpenAI returns 429 when the credit is gone.
    // The rate-limit wording promises it will pass, and this will not.
    const spent = res.status === 429 && creditGone(detail);
    throw tag(new Error("tts http " + res.status), {
      rateLimited: true,
      code: spent ? "quota" : (throttled ? "limited" : "server"), detail: detail
    });
  }
  // Anything else the provider refused: 400, 404, 415, 422. NOT badRequest:
  // that sentence names a model name and a base URL, the translate card's two
  // fields, and the read-aloud card has neither. A retired ElevenLabs voice id
  // (404, and the id is in the path) sent the reader off to check two controls
  // they cannot see, past the one control that is actually wrong.
  if (!res.ok) throw tag(new Error("tts http " + res.status), { code: "refused", detail: detail });
}

// The most of a line that qwen3-tts-flash will accept, cut where a listener
// would not notice the seam. Not a general splitter: one line, one request:
// speaking half a sentence and then half of the next one is worse than
// speaking one whole clause.
const QWEN_TTS_MAX_CHARS = 600;
function qwenFit(text) {
  const s = String(text || "");
  if (s.length <= QWEN_TTS_MAX_CHARS) return s;
  const head = s.slice(0, QWEN_TTS_MAX_CHARS);
  const at = (marks) => {
    let best = -1;
    for (const m of marks) best = Math.max(best, head.lastIndexOf(m));
    return best;
  };
  const cut = at(["。", "！", "？", ".", "!", "?", "\n"]);
  const soft = cut > 40 ? cut : at(["，", "；", "：", ",", ";", ":", " "]);
  return (soft > 40 ? head.slice(0, soft + 1) : head).trim();
}

// Read a DashScope SSE body and hand back everything its data: lines carried.
async function qwenPcmFromSse(res) {
  const reader = res.body && res.body.getReader ? res.body.getReader() : null;
  // Read-aloud has its own word for "nothing came back to play". badShape's
  // sentence asks the reader for a model that does not think out loud, which
  // is a sentence about translating: this card has no model of that kind and
  // no line to act on.
  if (!reader) throw tag(new Error("no stream"), { code: "noAudio" });
  const dec = new TextDecoder();
  const parts = [];
  let total = 0;
  let buf = "";
  // Whatever happens below, let go of the body. A reader abandoned mid-stream
  // holds the connection until the worker is collected, and this one is thrown
  // out of by a business error in the middle of a stream.
  const release = () => {
    try { reader.cancel(); } catch (_e) { /* already done with it */ }
  };
  const takeLine = (line) => {
    if (line.slice(0, 5) !== "data:") return;
    let payload;
    try { payload = JSON.parse(line.slice(5).trim()); } catch (_e) { return; }
    const d = payload && payload.output && payload.output.audio &&
      payload.output.audio.data;
    if (!d) {
      const err = qwenBizError(payload);
      if (err) throw err;
      return;
    }
    const chunk = bytesFromB64(d);
    parts.push(chunk);
    total += chunk.length;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        takeLine(buf.slice(0, nl).trim());
        buf = buf.slice(nl + 1);
      }
    }
    // The last event need not end in a newline, and a multi-byte character can
    // be sitting half-decoded in the decoder. Both used to be dropped, which
    // takes the end off the spoken line.
    buf += dec.decode();
    if (buf.trim()) takeLine(buf.trim());
  } finally {
    release();
  }
  if (!total) throw tag(new Error("qwen returned no audio"), { code: "noAudio" });
  const pcm = new Uint8Array(total);
  let at = 0;
  for (const part of parts) { pcm.set(part, at); at += part.length; }
  return pcm;
}

const escapeXml = (s) => String(s).replace(/[<>&'"]/g, (c) => (
  { "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]
));

// One utterance -> base64 audio (the shape both callers keep), one branch per
// provider kind. Google answers base64 JSON natively; the binary kinds are
// encoded here so the cache and the message envelope stay one format.
async function ttsSynthesize(text, t, targetLang) {
  const kind = t.provider.kind;
  let req;
  if (kind === "azure-speech") {
    // MAI-Voice personas get the reader's locale; a language MAI does not
    // speak falls back to the Multilingual default rather than staying silent.
    const mai = PROVIDERS.tts.maiVoiceFor(t.voice, targetLang);
    const voiceName = mai ? (mai.name || t.provider.defaultVoice) : t.voice;
    const docLang = mai && mai.locale ? mai.locale : "en-US";
    req = {
      url: "https://" + t.region + "." + t.hostSuffix + "/cognitiveservices/v1",
      init: {
        method: "POST",
        headers: {
          "Ocp-Apim-Subscription-Key": t.key,
          "Content-Type": "application/ssml+xml",
          "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3"
        },
        // xml:lang names the DOCUMENT language; the Multilingual voice family
        // detects and follows the language of the text itself.
        body: "<speak version='1.0' xml:lang='" + docLang + "'><voice name='" + voiceName + "'>" +
          escapeXml(text) + "</voice></speak>"
      }
    };
  } else if (kind === "google-tts") {
    const lang = PROVIDERS.tts.localeFor.google[PROVIDERS.tts.langKey(targetLang)];
    if (!lang) {
      throw tag(new Error("chirp has no " + (targetLang || "?")),
        { unsupportedTarget: true, code: "unsupportedTarget" });
    }
    req = {
      url: t.provider.baseUrl + "/v1/text:synthesize",
      init: {
        method: "POST",
        headers: { "X-Goog-Api-Key": t.key, "Content-Type": "application/json" },
        body: JSON.stringify({
          input: { text: text },
          // A fetched name already carries its locale and family; only the
          // short family names get assembled. But a fetched name is PINNED to
          // the language it was fetched for, and the reader can change target
          // language afterwards: that sent languageCode ja-JP carrying a
          // cmn-CN name, which is a 400 and a line that never speaks. The short
          // family name is the one that follows the reader, so it answers.
          voice: {
            languageCode: lang,
            name: googleVoiceName(t, lang)
          },
          audioConfig: { audioEncoding: "MP3" }
        })
      }
    };
  } else if (kind === "elevenlabs") {
    req = {
      url: t.provider.baseUrl + "/v1/text-to-speech/" + encodeURIComponent(t.voice) +
        "?output_format=mp3_44100_128",
      init: {
        method: "POST",
        headers: { "xi-api-key": t.key, "Content-Type": "application/json" },
        body: JSON.stringify({ text: text, model_id: t.model || "eleven_multilingual_v2" })
      }
    };
  } else if (kind === "fish-audio") {
    // Fish Audio: the model rides in a header, the voice is a library model
    // id (reference_id). No id means Fish's own default voice. Raw mp3 back.
    const headers = { "Authorization": "Bearer " + t.key, "Content-Type": "application/json",
      "model": /^[a-z0-9.\-]+$/.test(t.model || "") ? t.model : t.provider.defaultModel };
    const body = { text: text, format: "mp3" };
    if (t.voice) body.reference_id = t.voice;
    req = { url: t.provider.baseUrl + "/v1/tts", init: { method: "POST", headers, body: JSON.stringify(body) } };
  } else if (kind === "speechify") {
    // Speechify answers JSON with base64 audio_data (read below). simba-3.5
    // speaks 48 languages under one voice, routed by `language`.
    const loc = PROVIDERS.tts.localeFor.azure[PROVIDERS.tts.langKey(targetLang)] || "";
    const body = { input: text, voice_id: t.voice, model: t.model || t.provider.defaultModel,
      audio_format: "mp3" };
    if (loc) body.language = loc;
    req = {
      url: t.provider.baseUrl + "/v1/audio/speech",
      init: { method: "POST",
        headers: { "Authorization": "Bearer " + t.key, "Content-Type": "application/json" },
        body: JSON.stringify(body) }
    };
  } else if (kind === "soniox") {
    // Soniox: every voice speaks every one of its 60+ languages, but the
    // language of the text is required. Raw mp3 back.
    const lang = isoLang(targetLang || "en");
    req = {
      url: t.provider.baseUrl + "/tts",
      init: { method: "POST",
        headers: { "Authorization": "Bearer " + t.key, "Content-Type": "application/json" },
        body: JSON.stringify({ text: text, model: t.model || t.provider.defaultModel,
          language: lang, voice: t.voice || t.provider.defaultVoice, audio_format: "mp3" }) }
    };
  } else if (kind === "grok-tts") {
    // Grok Voice TTS: 20 officially supported BCP-47 languages, plus "auto"
    // for everything else so unlisted codes are never rejected with 400.
    // Returns raw MP3 bytes directly.
    const lang = PROVIDERS.tts.grokLangFor(targetLang) || "auto";
    req = {
      url: t.provider.baseUrl + "/v1/tts",
      init: {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + t.key,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          text: text,
          voice_id: t.voice || t.provider.defaultVoice,
          language: lang,
          output_format: { codec: "mp3", sample_rate: 24000, bit_rate: 128000 }
        })
      }
    };
  } else if (kind === "gemini-tts") {
    // Gemini's Interactions API. The model detects the language from the
    // text, so one voice reads every language.
    const model = /^[A-Za-z0-9.\-]+$/.test(t.model || "") ? t.model : t.provider.defaultModel;
    req = {
      url: t.provider.baseUrl + "/interactions",
      init: {
        method: "POST",
        headers: { "x-goog-api-key": t.key, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: model,
          input: [{ type: "user_input", content: [{ type: "text", text: text }] }],
          response_format: { type: "audio", mime_type: "audio/wav" },
          generation_config: { speech_config: [{ voice: t.voice }] }
        })
      }
    };
  } else if (kind === "qwen-tts") {
    if (!QWEN_TTS_LANGS.has(PROVIDERS.tts.langKey(targetLang))) {
      throw tag(new Error("qwen-tts has no " + (targetLang || "?")),
        { unsupportedTarget: true, code: "unsupportedTarget" });
    }
    // qwen3-tts-flash refuses more than 600 characters with a 400, and a 400
    // is a refusal we would tell the reader to fix by changing voice, which
    // would not help, because the fault is the length. A line can only get
    // here that long if a translation more than doubled a source already
    // capped at MAX_GROUP_CHARS, so this is a last resort and not a budget:
    // cut at the last sentence end, then the last clause break, and only fall
    // back to a hard cut if the line has no punctuation at all.
    text = qwenFit(text);
    req = {
      // The site the reader picked, not the provider's first entry: 百炼 runs
      // two independent platforms and resolveTts has already resolved which
      // one this key belongs to. Reading provider.baseUrl here sent every
      // line from a global-site account to the China host, which their key
      // does not answer to and the manifest was never asked to reach.
      url: (t.baseUrl || t.provider.baseUrl) +
        "/api/v1/services/aigc/multimodal-generation/generation",
      init: {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + t.key,
          "Content-Type": "application/json",
          // Streaming is not for speed here: the non-streaming reply hands
          // back only a URL on a storage host, and asking for that host is a
          // permission the feature does not need.
          "X-DashScope-SSE": "enable"
        },
        body: JSON.stringify({
          model: t.model || "qwen3-tts-flash",
          input: { text: text, voice: t.voice }
        })
      }
    };
  } else {
    // No key = no Authorization header at all (custom endpoints; the named
    // OpenAI provider cannot get here keyless: resolveTts threw).
    const headers = { "Content-Type": "application/json" };
    if (t.key) headers["Authorization"] = "Bearer " + t.key;
    req = {
      url: (t.baseUrl || t.provider.baseUrl) + "/audio/speech",
      init: {
        method: "POST",
        headers: headers,
        body: JSON.stringify({
          model: t.model,
          voice: t.voice,
          input: text,
          response_format: "mp3"
        })
      }
    };
  }
  let res;
  try {
    // Synthesis is the only fetch in this worker with no upper bound on it.
    // A connection that opens and then goes quiet keeps "Testing…" on the
    // settings page until the service worker is killed thirty seconds later,
    // and the user is looking at a button that will never answer. An abort
    // lands in the catch below as netfail: "cannot reach that endpoint",
    // which is what happened. 15s is generous for one sentence.
    res = await fetch(req.url, Object.assign({}, req.init, {
      signal: AbortSignal.timeout(TTS_TIMEOUT_MS)
    }));
  } catch (e) {
    // Which kind of "no answer" this was. A dropped connection is worth one
    // more try; the fifteen-second timeout above is not: see withTtsRetry.
    const timedOut = !!e && (e.name === "TimeoutError" || e.name === "AbortError");
    throw tag(new Error("tts fetch failed"),
      { netfail: true, timedOut: timedOut, code: "netfail" });
  }
  await ttsThrowForStatus(res);
  if (kind === "google-tts") {
    let data;
    try { data = await res.json(); } catch (_e) { data = null; }
    const b64 = data && typeof data.audioContent === "string" ? data.audioContent : "";
    if (!b64) throw tag(new Error("tts empty audio"), { code: "noAudio" });
    return b64;
  }
  if (kind === "qwen-tts") {
    return b64FromBuf(wavFromPcm(await qwenPcmFromSse(res), 24000).buffer);
  }
  if (kind === "gemini-tts") return geminiTtsAudio(res);
  if (kind === "speechify") {
    let data;
    try { data = await res.json(); } catch (_e) { data = null; }
    const b64 = data && typeof data.audio_data === "string" ? data.audio_data : "";
    if (!b64) throw tag(new Error("tts empty audio"), { code: "noAudio" });
    return b64;
  }
  const buf = await res.arrayBuffer();
  if (!buf || buf.byteLength === 0) {
    throw tag(new Error("tts empty audio"), { code: "noAudio" });
  }
  return b64FromBuf(buf);
}

// Gemini TTS answers WAV bytes, or JSON carrying base64 audio (WAV, or raw
// 16-bit PCM for the older generateContent shape). Find the audio either way.
async function geminiTtsAudio(res) {
  const type = (res.headers.get("content-type") || "").toLowerCase();
  if (type.indexOf("audio/") === 0) {
    const buf = await res.arrayBuffer();
    if (!buf || !buf.byteLength) throw tag(new Error("gemini tts empty audio"), { code: "noAudio" });
    return b64FromBuf(buf);
  }
  let data;
  try { data = await res.json(); } catch (_e) { data = null; }
  let found = null;
  const walk = (o, depth) => {
    if (found || !o || typeof o !== "object" || depth > 8) return;
    const b64 = typeof o.data === "string" && o.data.length > 100 ? o.data : "";
    const mime = String(o.mimeType || o.mime_type || "");
    if (b64 && (mime.indexOf("audio") === 0 || !mime)) { found = { b64, mime }; return; }
    for (const k of Object.keys(o)) walk(o[k], depth + 1);
  };
  walk(data, 0);
  if (!found) throw tag(new Error("gemini tts empty audio"), { code: "noAudio" });
  const bytes = bytesFromB64(found.b64);
  const isWav = bytes.length > 12 && String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === "RIFF";
  if (isWav) return found.b64;
  const rate = Number((/rate=(\d+)/.exec(found.mime) || [])[1]) || 24000;
  return b64FromBuf(wavFromPcm(bytes, rate).buffer);
}

// The language a settings-page message names, if it is one we offer: shape
// checked so nothing unprintable can ride in it, then membership checked
// against the one list of target languages. Anything else answers "", and the
// caller reads storage as before.
function ttsAskedLang(raw) {
  const s = String(raw || "");
  if (!/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(s)) return "";
  return self.YTDS_LANGS && self.YTDS_LANGS.get && self.YTDS_LANGS.get(s) ? s : "";
}

// User-initiated probe from the options page: the read-aloud twin of byoTest.
// The probe speaks in the CURRENT target language: for Google that is the
// language the voice name is built from, so testing anything else would pass
// on a voice that then fails on the first real subtitle.
async function ttsTest(voiceOverride, asked) {
  // The language first, and then resolve WITH it. This was the one path that
  // resolved without it, which made it the one path that would cheerfully
  // sample a voice the video is not going to get: the settings page said
  // "connected: sampled with Xiaoyi", played Xiaoyi, and YouTube then read
  // the line in the family default. A button whose whole job is to tell you
  // whether this will work has to be asked the same question the playback is.
  //
  // The page may name the language too. The language dropdown DOES write on
  // change, so reading storage is usually right, but "usually" is the same
  // race the provider had, one storage round-trip wide, and a button pressed
  // the instant after a change is exactly when it is open. Shape-checked
  // rather than trusted: a value that is not a language tag is ignored, not
  // spliced into a request.
  const a = asked || {};
  // Shape first, then membership. The shape alone let "en-US" through: well
  // formed, not one of our fifty, and the Google path then threw
  // unsupportedTarget for a language the extension does not offer, while
  // playback, reading the stored code, worked fine. An unknown code falls
  // back to storage exactly like a malformed one.
  const named = ttsAskedLang(a.targetLang);
  const targetLang = named || await new Promise((resolve) => {
    chrome.storage.sync.get({ targetLang: "zh-CN" }, (got) => {
      resolve((got && got.targetLang) || "zh-CN");
    });
  });
  const t = await resolveTts(targetLang, a.provider);
  if (t.provider.kind === "local-speech") {
    // Nothing to probe: no key, no endpoint. The settings page speaks the
    // sample itself, which IS the test.
    return { bytes: 0, ms: 0, voice: voiceOverride || t.voice, local: true,
      lang: targetLang };
  }
  // Previewing a voice you have not saved yet is the whole point of a preview:
  // the caller may name one, and it is honoured only if it belongs to the
  // provider actually resolved: the same predicate resolveTts applies to what
  // is in storage, not a second opinion. The second opinion this replaces was
  // the built-in table alone, which refuses every FETCHED voice: exactly the
  // ones a preview exists for. You pressed Preview on the name you had just
  // pulled down, heard the family default, and chose from that.
  if (voiceOverride && PROVIDERS.tts.voiceOwned(t.provider, voiceOverride)) {
    t.voice = voiceOverride;
  }
  // A sentence in the language being READ, not "Hi.": the point is to hear
  // this voice speak your language, and an English probe passes on a voice
  // that then mangles the first real subtitle.
  const line = (self.YTDS_LANGS && self.YTDS_LANGS.sample(targetLang)) || "Hi.";
  const started = Date.now();
  const b64 = await withTtsRetry(() => ttsSynthesize(line, t, targetLang));
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  const bytes = Math.floor(b64.length * 3 / 4) - pad;
  // The audio rides back so the settings page can play what it just paid for.
  return { bytes, ms: Date.now() - started, voice: t.voice, b64,
    mime: ttsMime(t.provider) };
}

// Speech for one subtitle line, as base64 the content script can turn into a
// Blob: sendMessage is JSON, an ArrayBuffer would not survive the trip. Small
// LRU so a replayed or re-entered cue does not bill the user twice; keyed by
// provider+voice+text because a voice change must not serve the old voice.
const TTS_CACHE = new Map();
const TTS_CACHE_MAX = 30;

function b64FromBuf(buf) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  const STEP = 0x8000;            // String.fromCharCode arg-count limit safety
  for (let i = 0; i < bytes.length; i += STEP) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + STEP));
  }
  return btoa(bin);
}

// Which provider and voice say a single word (Word Hovering and the Word
// Thesaurus): the Spoken Captions voice, or the word voice of its own.
function wordVoiceChoice(asked) {
  const a = asked || {};
  if (a.provider) return { provider: String(a.provider), voice: String(a.voice || "") };
  if (cfg.hoverSpeak === "own") {
    // "Own voice" with no provider stored yet is the browser's voice, which
    // is what the settings page shows as picked. Falling through to null
    // spoke hovered words with the (paid) Spoken Captions voice instead.
    if (PROVIDERS.tts.get(cfg.hoverTtsProvider)) {
      return { provider: cfg.hoverTtsProvider, voice: cfg.hoverTtsVoice };
    }
    return { provider: "local-speech", voice: "" };
  }
  return null;
}

async function ttsSpeak(text, targetLang, urgent, word) {
  const line = String(text || "").trim();
  if (!line) throw tag(new Error("tts empty input"), { code: "badRequest" });
  const wv = word ? wordVoiceChoice(word) : null;
  const t = wv ? await resolveTts(targetLang, wv.provider, wv.voice)
               : await resolveTts(targetLang);
  // Local speech never becomes bytes: a service worker has no
  // speechSynthesis, and there would be nothing to cache anyway. The reply
  // says "say this yourself" and the page that has a speaker does it.
  if (t.provider.kind === "local-speech") {
    return { local: true, voice: t.voice, lang: targetLang || "", cached: false };
  }
  // The language is part of the identity: the same line synthesized under a
  // different target is different audio (Google even bakes it into the voice).
  // The model and the address are part of what produced this audio. Without
  // them, changing the model on a custom server, or pointing it at a
  // different server entirely: went on replaying the previous one's voice for
  // everything still in the cache, which is the reader hearing a change they
  // asked for not happen.
  const key = t.provider.id + "|" + (t.model || "") + "|" + ttsCatalogBase(t) +
    "|" + t.voice + "|" + (targetLang || "") + "|" + line;
  const hit = TTS_CACHE.get(key);
  if (hit) {
    TTS_CACHE.delete(key);        // refresh recency
    TTS_CACHE.set(key, hit);
    return { b64: hit, mime: ttsMime(t.provider), cached: true };
  }
  // Only now: a cache hit must not wait on a round trip, and it cannot be
  // shed either. Past this point the request is going to the network, so the
  // backoff that a rate limit left behind has to be in memory before enqueue
  // decides whether to shed: that read is a real cross-process round trip and
  // running it after the decision is precisely the bug d5e7063 fixed on the
  // translation side.
  await hydrated;
  const b64 = await new Promise((resolve, reject) => enqueue(ttsLane, {
    text: line,
    targetLang: targetLang || "",
    urgent: !!urgent,
    // No cacheKey: TTS has its own store below. Handing one to the lane would
    // file audio under a translation namespace.
    send: () => withTtsRetry(() => ttsSynthesize(line, t, targetLang))
      .then((out) => [out]),
    resolve, reject
  }));
  TTS_CACHE.set(key, b64);
  if (TTS_CACHE.size > TTS_CACHE_MAX) {
    const oldest = TTS_CACHE.keys().next().value;
    TTS_CACHE.delete(oldest);
  }
  return { b64, mime: ttsMime(t.provider), cached: false };
}

// ---------------------------------------------------------------------------
// Runs one real request against the saved configuration and reports a code the
// popup turns into a sentence. Bypasses the lane: it is a user-initiated probe,
// not part of the playback stream.
async function byoTest(targetLang) {
  const t = await resolveByo();
  if (t.provider.kind === "deepl") {
    const langs = await deeplTargets(t);
    const want = DEEPL_TARGETS[targetLang];
    if (langs && want && !langs.includes(want.split("-")[0])) {
      throw tag(new Error("deepl target unsupported"), {
        unsupportedTarget: true, code: "unsupportedTarget"
      });
    }
    const out = await deeplTranslate(["Hello."], targetLang, t);
    return { sample: out[0] };
  }
  const out = await llmTranslate(["Hello."], targetLang, t);
  return { sample: out[0] };
}

// Model list from the user's own key, for the options page dropdown. Asking the
// endpoint beats shipping a curated list that quietly rots (gemini-2.0-flash was
// already out of quota on free keys before we ever tested it).
async function byoModels(providerId) {
  const t = await resolveByo({ needModel: false, provider: providerId });
  if (t.provider.kind === "deepl") return { models: [] };
  // Anthropic's /models wants the same x-api-key + version headers as a call.
  const headers = llmAuthHeaders(t);
  let res;
  try {
    res = await fetch(t.endpoint + "/models" + (isAnthropicApi(t.provider, t.endpoint) ? "?limit=100" : ""),
      { headers, signal: AbortSignal.timeout(BYO_LIST_TIMEOUT_MS) });
  } catch (_e) {
    throw tag(new Error("models fetch failed"), { netfail: true, code: "netfail" });
  }
  await throwForStatus(res, "llm");
  let data;
  try {
    data = await res.json();
  } catch (_e) {
    throw tag(new Error("models bad json"), { badShape: true, code: "badShape" });
  }
  const ids = ((data && data.data) || []).map((m) => m && m.id);
  // The endpoint and the key this list belongs to travel WITH it: the settings
  // page keeps the list across reloads, and a list fetched from one server (or
  // with one key) must not be shown for another. It never sees the key itself.
  return { models: PROVIDERS.usableModels(ids),
    forKey: await keyFingerprint(t.key), forBase: t.endpoint || "" };
}

// What this speech provider still offers. The shipped lists carry versions in
// their names (qwen3-tts-flash, tts-1, eleven_multilingual_v2) and the day a
// provider retires one, the dropdown here would go on offering it. The
// translation pane already asks; this is the same question on this side.
// Google and Azure have no model to choose, only voices, and both can already
// list those.
async function ttsModels(providerId) {
  const t = await resolveTts(undefined, providerId);
  const p = t.provider;
  if (!p.listModels) return { models: [], listable: false };
  const base = (t.baseUrl || "").replace(/\/+$/, "");
  if (!base) return { models: [], listable: false };
  // ElevenLabs authenticates with its own header, the way synthesis and the
  // voice list on this same provider already do. Sending it a Bearer token
  // reaches the right address and is refused there, which is the fault the
  // path fix above was meant to end, arriving one line later.
  const headers = !t.key ? {}
    : (p.keyHeader ? { [p.keyHeader]: t.key } : { Authorization: "Bearer " + t.key });
  let res;
  try {
    // Most of these are OpenAI-compatible servers whose address already ends
    // in /v1, so "/models" hangs off it. ElevenLabs is not: its base carries no
    // version, because synthesis and voices each name their own (/v1/… and
    // /v2/…). Asking it for /models is a 404 (measured) so "the model you
    // are using has been retired" could never fire for that provider, and the
    // comment below about the shape it answers with was written for a path
    // that has never returned anything.
    res = await fetch(base + (p.modelsPath || "/models"),
      { headers, signal: AbortSignal.timeout(TTS_TIMEOUT_MS) });
  } catch (_e) {
    throw tag(new Error("tts models fetch failed"), { netfail: true, code: "netfail" });
  }
  await ttsThrowForStatus(res);
  let data;
  try { data = await res.json(); } catch (_e) {
    // Same reason as the synthesis paths: badShape's sentence is about a
    // translation model answering in the wrong shape. What happened here is
    // that the server did not answer with a list.
    throw tag(new Error("tts models bad json"), { badShape: true, code: "noAudio" });
  }
  // OpenAI-compatible servers answer {data:[{id}]}; ElevenLabs answers a bare
  // array of {model_id}. Take whichever shape arrives.
  const rows = (data && data.data) || (Array.isArray(data) ? data : []);
  const ids = rows.map((m) => m && (m.id || m.model_id)).filter(Boolean);
  return { models: ids, listable: true,
    forKey: await keyFingerprint(t.key), forBase: ttsCatalogBase(t) };
}

// The address a stored catalogue belongs to, computed ONE way for everyone.
// The settings page tags a list it fetched with this and later asks for it back
// under the same name; where the two were computed differently the list was
// written down and never found again. Azure returned no tag at all (its
// request host is built from the region, and the provider has no baseUrl), and
// a custom server's list was tagged with the address the reader typed while the
// lookup asked for the provider's empty one. Both lists vanished on reopen.
function ttsCatalogBase(t) {
  const p = (t && t.provider) || {};
  if (p.kind === "azure-speech") {
    return "https://" + (t.region || "") + "." + (t.hostSuffix || "");
  }
  return String((t && t.baseUrl) || p.baseUrl || "").replace(/\/+$/, "");
}

// The read-aloud twin of byoModels: the voices this provider has FOR THE
// LANGUAGE BEING READ. Deliberately a button on the settings page rather than
// something the popup does on open: a menu that needs the network is a menu
// that is empty on a train, and the built-in family list is the answer when
// this fails. Google filters server-side; Azure returns everything it has and
// is narrowed here, which is why the result is cached rather than re-fetched.
async function ttsVoices(asked) {
  // Same two races the test button had, and it got neither fix at the time:
  // the provider dropdown does not write on change, and cfg refreshes on a
  // different async path than the page's write, so "fetch voices" could ask
  // whatever storage still held instead of the provider on screen.
  const a = asked || {};
  const t = await resolveTts(undefined, a.provider);
  const p = t.provider;
  if (!p.listVoices) return { voices: [], listable: false };
  const targetLang = ttsAskedLang(a.targetLang) || await new Promise((resolve) => {
    chrome.storage.sync.get({ targetLang: "zh-CN" }, (got) => {
      resolve((got && got.targetLang) || "zh-CN");
    });
  });
  let res;
  if (p.kind === "google-tts") {
    const lang = PROVIDERS.tts.localeFor.google[PROVIDERS.tts.langKey(targetLang)];
    if (!lang) {
      throw tag(new Error("chirp has no " + targetLang),
        { unsupportedTarget: true, code: "unsupportedTarget" });
    }
    try {
      res = await fetch(p.baseUrl + "/v1/voices?languageCode=" + encodeURIComponent(lang),
        { headers: { "X-Goog-Api-Key": t.key }, signal: AbortSignal.timeout(TTS_TIMEOUT_MS) });
    } catch (_e) {
      throw tag(new Error("voices fetch failed"), { netfail: true, code: "netfail" });
    }
    await ttsThrowForStatus(res);
    const data = await res.json().catch(() => null);
    const names = ((data && data.voices) || [])
      .map((v) => v && v.name).filter(Boolean);
    return { voices: names, listable: true,
      forKey: await keyFingerprint(t.key), forBase: ttsCatalogBase(t) };
  }
  if (p.kind === "openai-speech" && p.custom) {
    const base = (t.baseUrl || "").replace(/\/+$/, "");
    if (!base) return { voices: [], listable: false };
    try {
      res = await fetch(base + "/audio/voices",
        { headers: t.key ? { Authorization: "Bearer " + t.key } : {},
          signal: AbortSignal.timeout(TTS_TIMEOUT_MS) });
    } catch (_e) {
      throw tag(new Error("voices fetch failed"), { netfail: true, code: "netfail" });
    }
    // A server that never heard of this path says 404, and that is not a
    // failure worth a red line: it means "type the name", which is what this
    // provider has always meant. Everything else is a real refusal.
    if (res.status === 404) return { voices: [], listable: false };
    await ttsThrowForStatus(res);
    const data = await res.json().catch(() => null);
    // Kokoro answers {voices:["af_bella",…]}, AllTalk {voices:[{name}]},
    // some answer the bare array. Take whichever arrives; keep strings only.
    const rows = (data && (data.voices || data.data)) || (Array.isArray(data) ? data : []);
    const names = rows
      .map((v) => (typeof v === "string" ? v : (v && (v.name || v.id || v.voice_id))))
      .filter((v) => typeof v === "string" && v);
    return { voices: names, listable: true,
      forKey: await keyFingerprint(t.key), forBase: ttsCatalogBase(t) };
  }

  if (p.kind === "elevenlabs") {
    // 100 is the largest page the endpoint serves, and a library of cloned
    // voices goes past it. Without following the token the menu stopped at the
    // first hundred and everything after it looked deleted. Bounded at five
    // pages: a request per page against a 15s timeout each, and five hundred
    // entries is already more than a dropdown can be read at.
    // A Set, not an array: a page that repeats, see the token check below:
    // must not put the same voice in the menu twice, and neither must an
    // overlap between two pages of a library someone is editing while we walk
    // it. Insertion order is kept, so the list is still the endpoint's order.
    const seen = new Set();
    const names = {};
    let token = "";
    for (let page = 0; page < 5; page++) {
      try {
        res = await fetch(p.baseUrl + "/v2/voices?page_size=100" +
          (token ? "&next_page_token=" + encodeURIComponent(token) : ""),
          { headers: { "xi-api-key": t.key }, signal: AbortSignal.timeout(TTS_TIMEOUT_MS) });
      } catch (_e) {
        throw tag(new Error("voices fetch failed"), { netfail: true, code: "netfail" });
      }
      await ttsThrowForStatus(res);
      const data = await res.json().catch(() => null);
      for (const v of (data && data.voices) || []) {
        if (!v || !v.voice_id) continue;
        seen.add(v.voice_id);
        // The id is opaque; the service just told us what it is called. Losing
        // that turns the picker into a column of tokens.
        if (v.name) names[v.voice_id] = String(v.name);
      }
      const next = (data && data.has_more && data.next_page_token) || "";
      // A server that does not recognise the parameter answers page one again,
      // and hands back the same token with it. Following that asks five times
      // for one page and lists every voice five times: worse than the
      // truncation this loop replaced. The token has to move for us to.
      if (!next || next === token) break;
      token = next;
    }
    return { voices: [...seen], names: names, listable: true,
      forKey: await keyFingerprint(t.key), forBase: ttsCatalogBase(t) };
  }
  if (p.kind === "speechify" || p.kind === "fish-audio" || p.kind === "soniox") {
    return ttsVoicesSimple(p, t, targetLang);
  }
  if (p.kind === "grok-tts") {
    try {
      res = await fetch(p.baseUrl + "/v1/tts/voices",
        { headers: { Authorization: "Bearer " + t.key },
          signal: AbortSignal.timeout(TTS_TIMEOUT_MS) });
    } catch (_e) {
      throw tag(new Error("voices fetch failed"), { netfail: true, code: "netfail" });
    }
    await ttsThrowForStatus(res);
    const data = await res.json().catch(() => null);
    const ids = [];
    const names = {};
    const add = (id, name) => {
      id = String(id || "");
      if (!id || ids.includes(id)) return;
      ids.push(id);
      if (name) names[id] = String(name);
    };
    for (const v of (data && data.voices) || []) {
      if (v && v.voice_id) add(v.voice_id, v.name);
    }
    // Custom voices are optional and may be gated or unavailable for some keys.
    try {
      const res2 = await fetch(p.baseUrl + "/v1/custom-voices",
        { headers: { Authorization: "Bearer " + t.key },
          signal: AbortSignal.timeout(TTS_TIMEOUT_MS) });
      if (res2.ok) {
        const data2 = await res2.json().catch(() => null);
        for (const v of (data2 && data2.voices) || []) {
          if (v && v.voice_id) add(v.voice_id, v.name);
        }
      }
    } catch (_e) { /* keep built-in voices when custom voices are unavailable */ }
    return { voices: ids, names: names, listable: true,
      forKey: await keyFingerprint(t.key), forBase: ttsCatalogBase(t) };
  }
  // azure-speech
  try {
    res = await fetch("https://" + t.region + "." + t.hostSuffix +
      "/cognitiveservices/voices/list",
      { headers: { "Ocp-Apim-Subscription-Key": t.key },
        signal: AbortSignal.timeout(TTS_TIMEOUT_MS) });
  } catch (_e) {
    throw tag(new Error("voices fetch failed"), { netfail: true, code: "netfail" });
  }
  await ttsThrowForStatus(res);
  const data = await res.json().catch(() => null);
  const want = PROVIDERS.tts.localeFor.azure[PROVIDERS.tts.langKey(targetLang)] || "";
  const names = ((data && Array.isArray(data)) ? data : [])
    // Only neural voices, and only the language being read: the raw list is
    // several hundred long and most of it cannot say a word of it.
    .filter((v) => v && v.ShortName && /Neural/i.test(v.VoiceType || v.ShortName))
    .filter((v) => !want || String(v.Locale || "").toLowerCase() === want.toLowerCase())
    .map((v) => v.ShortName);
  return { voices: names, listable: true,
    forKey: await keyFingerprint(t.key), forBase: ttsCatalogBase(t) };
}

// Voice lists for the providers added in 1.5 (Speechify, Fish Audio,
// Soniox): one page of the voices that can read the language being read,
// with their display names.
// The ISO 639-1 base of a language tag, as speech services spell it: the
// extension's own "iw" is Hebrew "he" to them, and the Norwegian written forms
// (no, nb, nn) all count as Norwegian. "iw" filtered Speechify's voice list
// down to nothing and was refused by Soniox.
function isoLang(code) {
  const b = String(code || "").trim().split(/[-_]/)[0].toLowerCase();
  return ({ iw: "he", in: "id", ji: "yi", nb: "no", nn: "no" })[b] || b;
}
async function ttsVoicesSimple(p, t, targetLang) {
  const base = isoLang(targetLang);
  let url;
  if (p.kind === "speechify") url = p.baseUrl + "/v1/voices?limit=200";
  else if (p.kind === "fish-audio") {
    url = p.baseUrl + "/model?page_size=100" + (base ? "&language=" + encodeURIComponent(base) : "");
  } else url = "https://api.soniox.com/v1/tts-models";
  let res;
  try {
    res = await fetch(url, { headers: { Authorization: "Bearer " + t.key },
      signal: AbortSignal.timeout(TTS_TIMEOUT_MS) });
  } catch (_e) {
    throw tag(new Error("voices fetch failed"), { netfail: true, code: "netfail" });
  }
  await ttsThrowForStatus(res);
  const data = await res.json().catch(() => null);
  const ids = [];
  const names = {};
  const add = (id, name) => {
    id = String(id || "");
    if (!id || ids.includes(id)) return;
    ids.push(id);
    if (name) names[id] = String(name);
  };
  if (p.kind === "speechify") {
    for (const v of (data && data.voices) || []) {
      if (!v || !v.id) continue;
      const langs = [String(v.locale || "")].concat(((v.models || []).flatMap((m) =>
        (m.languages || []).map((l) => String(l.locale || "")))));
      if (base && !langs.some((l) => isoLang(l) === base)) continue;
      add(v.id, v.display_name);
    }
  } else if (p.kind === "fish-audio") {
    for (const v of (data && data.items) || []) if (v && v._id) add(v._id, v.title);
  } else {
    const want = t.model || p.defaultModel;
    const models = (data && data.models) || [];
    const m = models.find((x) => x && x.id === want) || models[0];
    for (const v of (m && m.voices) || []) if (v && v.id) add(v.id, v.id);
  }
  return { voices: ids, names: names, listable: true,
    forKey: await keyFingerprint(t.key), forBase: ttsCatalogBase(t) };
}

// Live target list, so a stale hard-coded table can never be the reason a user
// is told their language is unsupported.
async function deeplTargets(t) {
  try {
    // With no bound on it, a connection that opens and then goes quiet keeps
    // Save-and-test saying "Testing…" until the service worker is torn down:
    // the same shape as the two fetches next door, and the one this list was
    // missing. A language list is not worth more than fifteen seconds; the
    // caller treats null as "ask the hard-coded table instead".
    const res = await fetch(t.endpoint + "/languages?type=target", {
      headers: { Authorization: "DeepL-Auth-Key " + t.key },
      signal: AbortSignal.timeout(BYO_LIST_TIMEOUT_MS)
    });
    if (!res.ok) return null;
    const list = await res.json();
    if (!Array.isArray(list)) return null;
    return list.map((x) => String((x && x.language) || "").split("-")[0]);
  } catch (_e) {
    return null;
  }
}

// ---- install / update notifications --------------------------------------
// install  -> open the extension's own getting-started page once.
// update   -> feature bump (major/minor changed): open the release-notes page
//             once per version (user-disableable via the popup toggle);
//             patch bump: just a "NEW" badge on the icon (popup clears it).
// Dev reloads report previousVersion === current version and stay silent.
// Subtwin's own site: a feature update opens its "What's new" page
// (/updated, English or Chinese). Trailing slash: the page name is
// appended to it.
const SITE_URL = "https://subtwin.stream/";

function uiLang() {
  try {
    const ui = (chrome.i18n && chrome.i18n.getUILanguage()) || "";
    if (ui.toLowerCase().indexOf("zh") === 0) return "zh";
  } catch (_e) { /* ignore */ }
  return "en";
}

function isFeatureBump(prev, cur) {
  const p = String(prev || "").split(".");
  const c = String(cur || "").split(".");
  return (+c[0] || 0) !== (+p[0] || 0) || (+c[1] || 0) !== (+p[1] || 0);
}

function showUpdateBadge() {
  try {
    chrome.action.setBadgeText({ text: "NEW" });
    chrome.action.setBadgeBackgroundColor({ color: "#FF4D8D" });
  } catch (_e) { /* ignore */ }
}

// Map a browser language code onto one of the shipped target languages, or ""
// when it isn't offered. zh needs script handling; a few codes have legacy or
// sibling spellings; everything else matches on the base tag.
function mapAcceptToTarget(code) {
  const c = String(code || "").replace(/_/g, "-").toLowerCase();
  if (!c) return "";
  if (c.indexOf("zh") === 0) {
    return /hant|-tw|-hk|-mo/.test(c) ? "zh-TW" : "zh-CN";
  }
  const base = c.split("-")[0];
  const alias = { nb: "no", nn: "no", tl: "fil", he: "iw", in: "id" };
  const cand = alias[base] || base;
  return LANGS.get(cand) ? cand : "";
}

// First install only: guess the translation target from the browser's own
// preferred-content languages. The UI language is the wrong signal on its own:
// much of the measured user base reads Chinese on an English-UI browser, and
// their accept-languages list usually still carries zh. The guess is written
// once, only when sync holds no targetLang (a reinstall under the same account
// keeps whatever the user had), and the start page shows it with a one-click
// change. Existing users are never touched: the static default stays zh-CN.
// `force` is the reset: "back to how it was when first installed" has to
// include this guess, and the stored value is exactly what the reset just
// wrote. Without it a reader in Vietnamese pressed Reset and started getting
// Chinese subtitles: DEFAULTS carries zh-CN, and install-time derivation was
// the only thing that had ever overwritten it.
function deriveTargetLang(force, done) {
  const finished = (code) => { if (done) { try { done(code || ""); } catch (_e) { /* ignore */ } } };
  try {
    chrome.storage.sync.get("targetLang", (got) => {
      if (!force && got && typeof got.targetLang === "string" && got.targetLang) {
        finished(got.targetLang); return;
      }
      const uiLangCode = () => {
        try { return (chrome.i18n && chrome.i18n.getUILanguage && chrome.i18n.getUILanguage()) || ""; }
        catch (_e) { return ""; }
      };
      const finish = (codes) => {
        let pick = "";
        for (const c of codes) { pick = mapAcceptToTarget(c); if (pick) break; }
        const chosen = pick || "en";
        try { chrome.storage.sync.set({ targetLang: chosen }, () => finished(chosen)); }
        catch (_e) { finished(chosen); }
      };
      try {
        chrome.i18n.getAcceptLanguages((accepts) => {
          finish([].concat(accepts || [], [uiLangCode()]));
        });
      } catch (_e) { finish([uiLangCode()]); }
    });
  } catch (_e) { finished(""); }
}

chrome.runtime.onInstalled.addListener((details) => {
  const cur = chrome.runtime.getManifest().version;
  if (details.reason === "install") {
    deriveTargetLang();
    // Let the drag grip show itself on the first few videos. Install only:
    // an upgrade must not pester people who already know how to drag.
    // The corner-menu arrow rides along: new installs have never seen it.
    try { chrome.storage.local.set({ handleHintsLeft: 3, menuHintsLeft: 3 }); } catch (_e) {}
    // The extension's own page, not the site: it works offline, it is already
    // in the user's language, and step 2 (the subtitle box can be dragged) is
    // the one thing new users demonstrably miss.
    try {
      chrome.tabs.create({ url: chrome.runtime.getURL("options.html") + "#start" });
    } catch (_e) { /* ignore */ }
    return;
  }
  if (details.reason !== "update") return;
  // The corner menu is NEW: people updating have never seen the arrow either,
  // so its pulse seeds once here too, and only once. The key's very presence
  // (even a spent 0) marks the budget as already given, so later updates
  // never re-pester (the grip's install-only rule, kept for a feature that
  // this time is genuinely new to everyone).
  try {
    chrome.storage.local.get({ menuHintsLeft: null }, (got) => {
      if (!got || got.menuHintsLeft == null) {
        chrome.storage.local.set({ menuHintsLeft: 3 });
      }
    });
  } catch (_e) { /* ignore */ }
  const prev = details.previousVersion || "";
  if (!prev || prev === cur) return;
  chrome.storage.local.get({ updShownFor: "" }, (got) => {
    if (got.updShownFor === cur) return;           // already announced this version
    chrome.storage.local.set({ updShownFor: cur, updWhatsNew: cur });
    if (!isFeatureBump(prev, cur)) { showUpdateBadge(); return; }
    chrome.storage.sync.get({ updateNotes: true, uiLocale: "auto" }, (s) => {
      if (s && s.updateNotes && SITE_URL) {
        // The popup and the settings page honour the interface-language
        // override for this same link; this was the one caller still asking
        // the browser, so a reader who had chosen Chinese on an English
        // Chrome was sent to the English notes.
        const loc = s.uiLocale && s.uiLocale !== "auto" ? String(s.uiLocale) : "";
        const lang = loc ? (loc.toLowerCase().indexOf("zh") === 0 ? "zh" : "en") : uiLang();
        try {
          chrome.tabs.create({
            url: SITE_URL + "updated?ver=" + cur + "&lang=" + lang + "&src=ext"
          });
          return;
        } catch (_e) { /* fall through to the badge */ }
      }
      showUpdateBadge();
    });
  });
});

// ---------------------------------------------------------------------------
// sites the reader switches on (sites/more/list.js)
// ---------------------------------------------------------------------------
// The manifest lists them as optional, so Chrome runs nothing there until the
// reader says yes. The answer is a permission, and Chrome keeps it: this only
// keeps the registered scripts in step with it. Registered scripts survive a
// restart of the browser but not an update of the extension, so they are
// checked whenever the worker starts.
const MORE_SITES = self.__dsMoreSites;
const MORE_PAGE_JS = ["sites/more/list.js", "sites/common/subtext.js", "sites/common/duck.js", "sites/more/inject.js"];
const MORE_UI_JS = ["fonts.js", "sites/more/list.js", "sites/more/site.js", "vendor/pinyin-pro.js", "translit.js",
  "pinyin.js", "sites/common/subtext.js", "subparse.js", "ocr.js", "content.js"];
const MORE_CSS = ["content.css", "sites/more/site.css"];

async function moreSiteScripts() {
  const want = [];
  for (const s of MORE_SITES.list) {
    const matches = [];
    for (const o of s.origins) if (await chrome.permissions.contains({ origins: [o] })) matches.push(o);
    if (!matches.length) continue;
    want.push({ id: "more-" + s.id + "-page", matches, js: MORE_PAGE_JS, runAt: "document_start", world: "MAIN" });
    want.push({ id: "more-" + s.id + "-ui", matches, js: MORE_UI_JS, css: MORE_CSS, runAt: "document_idle", world: "ISOLATED" });
  }
  return want;
}
const sameScript = (a, b) => ["matches", "js", "css"].every((k) =>
  (a[k] || []).map((x) => String(x).replace(/^\//, "")).join("|") === (b[k] || []).join("|"));
async function moreSitesSync() {
  const want = await moreSiteScripts();
  const have = (await chrome.scripting.getRegisteredContentScripts()).filter((c) => c.id.startsWith("more-"));
  const stale = have.filter((h) => !want.some((w) => w.id === h.id && sameScript(h, w))).map((h) => h.id);
  if (stale.length) await chrome.scripting.unregisterContentScripts({ ids: stale });
  const fresh = want.filter((w) => !have.some((h) => h.id === w.id) || stale.includes(w.id));
  if (fresh.length) await chrome.scripting.registerContentScripts(fresh);
}
// One at a time: the worker starting, the update and the grant can all ask in
// the same moment, and registering an id twice is an error.
let moreSitesTurn = Promise.resolve();
function moreSitesCheck() {
  moreSitesTurn = moreSitesTurn.then(moreSitesSync).catch((e) => { console.warn("Subtwin sites:", e && e.message); });
  return moreSitesTurn;
}
// The popup notes which tab it was opened on before Chrome asks, because the
// question can close the popup. A yes reloads that tab, and Subtwin is there.
async function moreSitesGranted() {
  await moreSitesCheck();
  if (!sessionStore) return;
  const got = await sessionStore.get({ moreSiteTab: null });
  const w = got && got.moreSiteTab;
  if (!w || Date.now() - w.at > 180000) return;
  const site = MORE_SITES.byId(w.site);
  if (!site || !(await chrome.permissions.contains({ origins: site.origins }))) return;
  await sessionStore.remove("moreSiteTab");
  chrome.tabs.reload(w.tab, () => void chrome.runtime.lastError);
}
if (chrome.scripting && chrome.permissions && chrome.permissions.onAdded) {
  chrome.permissions.onAdded.addListener(() => { moreSitesGranted().catch(() => {}); });
  chrome.permissions.onRemoved.addListener(() => { moreSitesCheck(); });
  moreSitesCheck();
}

// Keyboard shortcuts. The manifest suggests no keys at all, so nothing here
// fires until someone binds one on Chrome's own shortcuts page: no default
// keystroke of ours can collide with YouTube's, and a viewer who never opens
// that page sees no change whatsoever.
//
// Both commands write the SAME sync key the popup switch and the in-player
// menu write, and let storage.onChanged carry it the rest of the way. That is
// why there is no tab query here: the setting is global (it always was), so a
// press with no YouTube tab in front still leaves it where it was put, and
// every surface that shows it repaints itself.
const COMMAND_KEYS = {
  "toggle-subtitles": ["enabled", true],
  "toggle-read-aloud": ["ttsEnabled", false],
  // Hiding just the translation, keeping the original, is a thing a language
  // learner does over and over in one video: guess first, then check. The
  // setting has always existed; it lived four clicks deep in the line-style
  // panel, which is the wrong depth for something done that often. A command
  // with no suggested key costs nothing to everyone who never binds it, and
  // costs no room in the player menu, which is already at five items and opens
  // over the picture.
  "toggle-translation-line": ["showTranslation", true]
};

if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener((command) => {
    const pair = COMMAND_KEYS[command];
    if (!pair) return;                     // a name we do not own
    const [key, dflt] = pair;
    // Read before flipping: the worker is killed after thirty seconds idle, so
    // no in-memory copy of the switch can be trusted to still be there when a
    // key is pressed an hour later.
    chrome.storage.sync.get({ [key]: dflt }, (got) => {
      chrome.storage.sync.set({ [key]: !(got && got[key]) });
    });
  });
}

// The content script paints its strings through chrome.i18n, which answers in
// the BROWSER's language. Everything else honours the interface-language
// override (i18n-runtime.js fetches the chosen _locales table); the player
// side cannot fetch that file itself: a content script's fetch of an
// extension resource needs web_accessible_resources, so it asks here.
let uiTableCache = { loc: "", table: null };
async function uiTableFor() {
  const got = await new Promise((res) => chrome.storage.sync.get({ uiLocale: "auto" }, res));
  const loc = got && got.uiLocale;
  if (!loc || loc === "auto" || !/^[A-Za-z]{2,3}(_[A-Za-z]{2,4})?$/.test(String(loc))) return null;
  if (uiTableCache.loc === loc && uiTableCache.table) return uiTableCache.table;
  const r = await fetch(chrome.runtime.getURL("_locales/" + loc + "/messages.json"));
  if (!r.ok) return null;
  const table = await r.json();
  uiTableCache = { loc: String(loc), table };
  return table;
}

// Settings-page probes: they test keys, list models and voices, and can spend
// the reader's account. Only the extension's own pages (popup, settings) ask
// for them; a tab, even one of our content scripts, never does.
const PAGE_ONLY = new Set(["guessTargetLang", "byoTest", "byoModels", "ttsTest",
  "ttsModels", "ttsVoices", "catalogTag", "vocabImport"]);
// The extension's own pages are sender.url chrome-extension://<id>/...; the
// settings page opens in a tab, so sender.tab alone does not tell a content
// script (a web page's URL) from it.
const OWN_PAGE = chrome.runtime.getURL("");
function fromOwnPage(sender) {
  return !!sender && typeof sender.url === "string" && sender.url.indexOf(OWN_PAGE) === 0;
}
// ---- reading subtitles from the picture (OCR) --------------------------------
// content.js (ocr.js) sends the cleaned-up subtitle strip of the video frame.
// The built-in reader is Tesseract, which needs a worker, which a service
// worker cannot start: it runs in the extension's offscreen page, opened on
// first use. The AI reader is the reader's own model (it must accept images).
const OCR_DOC = "ocr/offscreen.html";
let ocrDocOpening = null;
async function ensureOcrDoc() {
  try {
    if (chrome.runtime.getContexts) {
      const have = await chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [chrome.runtime.getURL(OCR_DOC)]
      });
      if (have && have.length) return;
    }
  } catch (_e) { /* older Chrome: try to create and accept "already exists" */ }
  if (!ocrDocOpening) {
    ocrDocOpening = chrome.offscreen.createDocument({
      url: OCR_DOC,
      reasons: ["WORKERS"],
      justification: "Reads subtitles that are burned into the video picture (text recognition in a worker)."
    }).catch((e) => {
      if (!/single offscreen|already/i.test(String(e && e.message))) throw e;
    }).finally(() => { ocrDocOpening = null; });
  }
  await ocrDocOpening;
}
const OCR_LANG_RE = /^[a-z]{3}(?:_[a-z]{3,4})?$/;
async function ocrLocal(op, lang, image, psm) {
  if (!OCR_LANG_RE.test(String(lang || ""))) return { ok: false, code: "nolang" };
  await ensureOcrDoc();
  const r = await chrome.runtime.sendMessage({ target: "ocr-offscreen", op, lang, image,
    psm: psm === "7" ? "7" : "6" });
  return r || { ok: false, code: "ocr" };
}
// One line of instruction, the strip as an image. The answer is the text as
// seen, line for line, or NONE.
async function ocrAi(image) {
  const target = await resolveByo({});
  if (target.provider.kind !== "llm") return { ok: false, code: "aiNoVision" };
  const messages = [
    { role: "system", content: "You read subtitles from video frames. Answer with the subtitle text exactly as written, " +
      "one line per subtitle line, in its original language and script. No translation, no comments, no quotes, no dashes " +
      "added. If the image holds no subtitle text, answer NONE." },
    { role: "user", content: [
      { type: "text", text: "The subtitle text in this image:" },
      { type: "image_url", image_url: { url: image } }
    ] }
  ];
  let out;
  try {
    out = await laneDirect(byoLane, () => llmOnce([""], "", target, { messages, unpack: (c) => [String(c || "")] }));
  } catch (e) {
    const code = (e && e.code) || "ocr";
    // A model without eyes answers 400 about the image part.
    return { ok: false, code: code === "badRequest" || code === "http400" ? "aiNoVision" : code };
  }
  const text = noDash(String((out && out[0]) || "").replace(/^```[^\n]*\n?|\n?```$/g, "").trim());
  if (!text || /^NONE\.?$/i.test(text)) return { ok: true, lines: [] };
  return { ok: true, lines: text.split(/\r?\n/).map((t) => ({ text: t, conf: null })) };
}
function onOcrMessage(msg, sender, sendResponse) {
  if (sender && sender.id && sender.id !== chrome.runtime.id) { sendResponse({ ok: false, code: "refused" }); return false; }
  const image = typeof msg.image === "string" && /^data:image\/(png|jpeg);base64,/.test(msg.image) &&
    msg.image.length < 4000000 ? msg.image : "";
  let job;
  if (msg.type === "ocrPrepare") job = ocrLocal("prepare", msg.lang, "");
  else if (!image) job = Promise.resolve({ ok: false, code: "badImage" });
  else if (msg.engine === "ai") job = cfgReady.then(() => ocrAi(image));
  else job = ocrLocal("read", msg.lang, image, msg.psm);
  job.then((r) => sendResponse(r), (e) => sendResponse({ ok: false, code: (e && e.code) || "ocr" }));
  return true;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && PAGE_ONLY.has(msg.type) && !fromOwnPage(sender)) {
    sendResponse({ ok: false, code: "refused" });
    return false;
  }
  if (msg && (msg.type === "ocr" || msg.type === "ocrPrepare")) return onOcrMessage(msg, sender, sendResponse);
  // A word voice named in the message (provider + voice) is a settings-page
  // preview too; from a web page only the stored choice applies.
  if (msg && msg.type === "ttsSpeak" && !fromOwnPage(sender) && msg.word && typeof msg.word === "object") {
    msg.word = {};
  }
  if (msg && msg.type === "uiTable") {
    uiTableFor().then((t) => sendResponse(t || null)).catch(() => sendResponse(null));
    return true;                                            // async reply
  }
  if (msg && msg.type === "guessTargetLang") {
    // The popup's reset, asking for the install-time guess again. One
    // implementation of "which language does this reader want", not two.
    deriveTargetLang(true, (code) => sendResponse({ ok: !!code, targetLang: code }));
    return true;                                            // async reply
  }
  if (msg && msg.type === "fontBytes") {
    // A font the reader imported on the settings page, wanted by the subtitle
    // layer. The copy lives in this extension's IndexedDB, which a content
    // script cannot open, so the bytes make one hop, as text. Only ids of
    // our own minting are looked up; anything else is answered with nothing.
    const F = self.YTDS_FONTS;
    const id = msg.id;
    // `why` tells the two refusals apart: a test cannot otherwise see whether
    // the id check exists, since a worker without the store says no to
    // everything.
    if (!F || !F.isImport(id)) { sendResponse({ ok: false, why: "notImport" }); return false; }
    // Only this extension's own pages and content scripts are answered.
    if (sender && sender.id && sender.id !== chrome.runtime.id) { sendResponse({ ok: false, why: "sender" }); return false; }
    F.importGet(id).then((rec) => {
      if (rec && rec.bytes) sendResponse({ ok: true, b64: F.b64(new Uint8Array(rec.bytes)), name: rec.name || "" });
      else sendResponse({ ok: false, why: "missing" });
    }).catch(() => sendResponse({ ok: false, why: "store" }));
    return true;                                            // async reply
  }
  if (msg && msg.type === "openOptions") {
    // The in-player menu's settings row. A content script cannot call
    // openOptionsPage itself; this is the whole errand.
    try { chrome.runtime.openOptionsPage(); } catch (_e) { /* ignore */ }
    sendResponse({ ok: true });
    return false;
  }
  // The tlang rate-limit gate: content.js reports what inject saw, and asks
  // on every new video whether to even try. Every handler waits for hydration
  // first: a worker is killed after thirty seconds idle and the gate outlasts
  // that, so "cold worker, first message is about the gate" is the ordinary
  // case. The first cut answered from the unhydrated zeros: doubling restarted
  // from the base on every worker rebirth, and a clear against apparent zeros
  // was silently swallowed and then overwritten by hydration. Each chain
  // carries a catch: an answer of ok:false beats a channel that never closes.
  if (msg && msg.type === "tlangLimited") {
    cfgReady.then(() => hydrated).then(() => {
      sendResponse({ ok: true, gateUntil: tlangLimited() });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg && msg.type === "tlangCleared") {
    cfgReady.then(() => hydrated).then(() => {
      tlangCleared();
      sendResponse({ ok: true });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }
  // The own-key lane's gate, asked the same way and for the same reason: the
  // download waits it out with a countdown instead of firing thirty chunks at
  // a door the worker already knows is shut. tlangGate above answers for
  // YouTube's whole-track lane; this one answers for the reader's own key.
  if (msg && msg.type === "byoGate") {
    cfgReady.then(() => hydrated).then(() => {
      const gated = Date.now() < byoLane.gateUntil;
      sendResponse({ ok: true, gated, gateUntil: byoLane.gateUntil });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg && msg.type === "tlangGate") {
    cfgReady.then(() => hydrated).then(() => {
      const gated = Date.now() < tlangGate.gateUntil;
      // An expired gate answered about is a gate that can be put down: in auto
      // mode the steering itself keeps aligned tracks from ever arriving, so
      // the "success clears it" path is unreachable there and the backoff
      // would only ever grow across the whole browser session. Expiry is the
      // honest reset point: the next refusal starts again from the base,
      // which also restores the probing cadence instead of freezing it at the
      // cap. (A refusal DURING the window still doubles, as before.)
      // Expired AND quiet for one more window: only then is the backoff put
      // down. Clearing it at the first look after expiry (the old rule) meant
      // tlangLimited never saw a backoff to double, so it never grew past the
      // base two minutes however often the door was shut again.
      if (!gated && tlangGate.gateUntil &&
          Date.now() - tlangGate.gateUntil > tlangGate.backoffMs) tlangCleared();
      sendResponse({ ok: true, gated, gateUntil: tlangGate.gateUntil });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg && msg.type === "videoLeft") {
    dropPlaybackJobs(gtxLane, "left the video");
    dropPlaybackJobs(byoLane, "left the video");
    // Read-aloud is playback too, and on a run of shorts a queue of lines for
    // a video nobody is watching is exactly the traffic that earns the next
    // rate limit, which the NEXT short then waits out in silence.
    dropPlaybackJobs(ttsLane, "left the video");
    sendResponse({ ok: true });
    return false;
  }
  if (msg && msg.type === "romanize") {
    // Readings for subtitle words the page cannot read on its own (kanji,
    // unvowelled Arabic and Hebrew, Thai, Khmer…). Free endpoint, cached.
    romanizeWords(Array.isArray(msg.words) ? msg.words.slice(0, 40) : [], String(msg.lang || ""),
      typeof msg.context === "string" ? msg.context : "")
      .then((readings) => sendResponse({ ok: true, readings }))
      .catch(() => sendResponse({ ok: false, readings: {} }));
    return true;
  }
  if (msg && msg.type === "wordInfo") {
    // The word card for languages without a bundled dictionary.
    wordInfo(String(msg.word || "").slice(0, 80), String(msg.lang || ""), String(msg.targetLang || ""))
      .then((info) => sendResponse(Object.assign({ ok: true }, info)))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg && msg.type === "vocabEdit") {
    vocabEdit(Array.isArray(msg.ops) ? msg.ops : [], {
      cardsDrop: Array.isArray(msg.cardsDrop) ? msg.cardsDrop : [],
      cardsDropOrphans: !!msg.cardsDropOrphans,
    }).then((r) => sendResponse(Object.assign({ ok: true }, r)))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  if (msg && msg.type === "wordCardSave") {
    // Build and keep the card of a word just saved to the Thesaurus.
    const w = String(msg.word || "").slice(0, 80), l = String(msg.lang || "");
    if (!w) { sendResponse({ ok: false }); return; }
    saveWordCard(w, l, String(msg.targetLang || ""), String(msg.py || ""))
      .then((card) => sendResponse({ ok: true, card }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg && msg.type === "vocabImport") {
    vocabImport(msg.data && typeof msg.data === "object" ? msg.data : {})
      .then((r) => sendResponse(Object.assign({ ok: true }, r)))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }
  if (msg && msg.type === "dictLookup") {
    // The word card's dictionary: bundled data only, no network.
    const D = self.YTDS_ZHDICT;
    if (!D) { sendResponse({ ok: false }); return; }
    // ...plus the word's HSK 3.0 level for the card's badge (bundled too).
    Promise.all([D.lookup(msg.word), hskLevel(String(msg.word || ""))])
      .then(([r, hsk]) => sendResponse(Object.assign({ ok: true }, r, hsk ? { hsk } : {})))
      .catch(() => sendResponse({ ok: false }));
    return true;                                            // async reply
  }
  if (msg && msg.type === "translate") {
    translate(msg.text, msg.targetLang, msg.urgent, msg.context)
      .then((translated) => sendResponse({ ok: true, translated }))
      .catch((err) => sendResponse({
        ok: false,
        error: String(err),
        code: (err && err.code) || "",
        netfail: !!(err && err.netfail),
        shed: !!(err && err.shed),
        stale: !!(err && err.stale),
        authFailed: !!(err && err.authFailed),
        noPerm: !!(err && err.noPerm),
        noKey: !!(err && err.noKey)
      }));
    return true; // keep the message channel open for the async response
  }
  if (msg && msg.type === "translateAligned") {
    translateAligned(msg.texts, msg.targetLang, msg.urgent, msg.context)
      .then((r) => sendResponse(Object.assign({ ok: true }, r)))
      .catch((err) => sendResponse({
        ok: false,
        error: String(err),
        code: (err && err.code) || "",
        netfail: !!(err && err.netfail),
        shed: !!(err && err.shed),
        stale: !!(err && err.stale),
        authFailed: !!(err && err.authFailed),
        noPerm: !!(err && err.noPerm),
        noKey: !!(err && err.noKey)
      }));
    return true;
  }
  if (msg && msg.type === "exportTranslate") {
    translateExport(msg.groups || [], msg.targetLang, msg.context)
      .then((values) => sendResponse({ ok: true, values }))
      .catch((err) => sendResponse({
        ok: false,
        error: String(err),
        code: (err && err.code) || "",
        netfail: !!(err && err.netfail),
        stale: !!(err && err.stale),
        authFailed: !!(err && err.authFailed),
        noPerm: !!(err && err.noPerm),
        noKey: !!(err && err.noKey)
      }));
    return true;
  }
  if (msg && msg.type === "sumInfo") {
    cfgReady.then(async () => {
      let name = "", nameKey = "", configured = false, kind = "";
      try {
        const t = await resolveByo({ needModel: false });
        configured = true;
        kind = t.provider.kind;
        name = t.provider.short || t.provider.name || t.provider.id;
        // The worker has no locale table; the content script does. Send the
        // key so the confirm sentence can say "Browser", not 「浏览器」.
        nameKey = t.provider.shortKey || "";
      } catch (_e) { /* unconfigured: the empty state says so */ }
      sendResponse({ ok: true, configured: configured, kind: kind, name: name,
        nameKey: nameKey });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg && msg.type === "sumMap") {
    sumJobChecked(sumMapMessages(String(msg.text || ""), msg.targetLang), msg.targetLang, "sum map")
      .then((v) => sendResponse({ ok: true, notes: v }))
      .catch((err) => sendResponse({ ok: false,
        code: (err && err.code) || "failed", error: String(err) }));
    return true;
  }
  if (msg && msg.type === "sumReduce") {
    sumJobChecked(sumReduceMessages((msg.notes || []).map(String), msg.targetLang), msg.targetLang, "sum reduce")
      .then((v) => sendResponse({ ok: true, summary: v }))
      .catch((err) => sendResponse({ ok: false,
        code: (err && err.code) || "failed", error: String(err) }));
    return true;
  }
  if (msg && msg.type === "sumOnce") {
    sumJobChecked(sumOnceMessages(String(msg.text || ""), msg.targetLang), msg.targetLang, "sum once")
      .then((v) => sendResponse({ ok: true, summary: v }))
      .catch((err) => sendResponse({ ok: false,
        code: (err && err.code) || "failed", error: String(err) }));
    return true;
  }
  if (msg && msg.type === "ttsModels") {
    cfgRefresh()
      .then(() => ttsModels(msg.provider))
      .then((r) => sendResponse(Object.assign({ ok: true }, r)))
      .catch((e) => sendResponse({ ok: false, code: (e && e.code) || "failed",
        detail: (e && e.detail) || "" }));
    return true;
  }
  if (msg && msg.type === "ttsVoices") {
    cfgReady.then(cfgRefresh)
      .then(() => ttsVoices({ provider: msg.provider, targetLang: msg.targetLang }))
      // `names` rides along or the picker shows ids. ElevenLabs identifies a
      // voice by an opaque token and sends the human name separately, which
      // ttsVoices collects for exactly this reason, and this line used to
      // drop it on the floor, turning that provider's menu into a column of
      // tokens. Nobody saw it because it was the one provider never called
      // for real until 2026-08-29.
      .then((r) => sendResponse({ ok: true, voices: r.voices,
        names: r.names || null, listable: r.listable,
        forKey: r.forKey || "", forBase: r.forBase || "" }))
      .catch((err) => sendResponse({
        ok: false,
        code: (err && err.code) || "failed",
        // The provider's own words, shown under ours like the test button does.
        detail: (err && err.detail) || "",
        error: String(err)
      }));
    return true;
  }
  if (msg && msg.type === "byoModels") {
    cfgReady.then(cfgRefresh)
      .then(() => byoModels(msg.provider))
      .then((r) => sendResponse({ ok: true, models: r.models,
        forKey: r.forKey || "", forBase: r.forBase || "" }))
      .catch((err) => sendResponse({
        ok: false,
        code: (err && err.code) || "failed",
        error: String(err),
        detail: (err && err.detail) || ""
      }));
    return true;
  }
  // What the settings page needs to look up a catalogue it stored earlier:
  // which endpoint and which key are in force right now, the key given only as
  // the same one-way fingerprint the list was tagged with. Deliberately not a
  // way to read a key: the fingerprint cannot be turned back into one, and
  // the settings page has never held key values.
  if (msg && msg.type === "catalogTag") {
    cfgReady.then(cfgRefresh)
      .then(async () => {
        const kind = msg.kind === "tts" ? "tts" : "byo";
        if (kind === "tts") {
          const t = await resolveTts(undefined, msg.provider);
          return { base: ttsCatalogBase(t), key: t.key };
        }
        const t = await resolveByo({ needModel: false, provider: msg.provider });
        return { base: t.endpoint || "", key: t.key };
      })
      .then(async (r) => sendResponse({ ok: true, forBase: r.base,
        forKey: await keyFingerprint(r.key) }))
      // A provider with no key yet has no catalogue either; that is not an
      // error worth a message, it just means nothing will be restored.
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg && msg.type === "byoTest") {
    cfgReady
      .then(cfgRefresh)
      .then(() => byoTest(msg.targetLang || "zh-CN"))
      .then((r) => sendResponse({ ok: true, sample: r.sample }))
      .catch((err) => sendResponse({
        ok: false,
        code: (err && err.code) || "failed",
        error: String(err),
        detail: (err && err.detail) || ""
      }));
    return true;
  }
  if (msg && msg.type === "ttsTest") {
    cfgReady
      .then(cfgRefresh)
      .then(() => ttsTest(msg.voice, { provider: msg.provider, targetLang: msg.targetLang }))
      .then((r) => sendResponse({ ok: true, bytes: r.bytes, ms: r.ms, voice: r.voice,
        b64: r.b64, mime: r.mime, local: r.local, lang: r.lang }))
      .catch((err) => sendResponse({
        ok: false,
        code: (err && err.code) || "failed",
        error: String(err),
        // What the provider actually said. The translate test and the voice
        // list both carry this; the synthesis test dropped it, so the settings
        // page could only show the generic "try another voice" over a refusal
        // whose own words ("voice not found", "API not enabled") were the fix.
        detail: (err && err.detail) || ""
      }));
    return true;
  }
  if (msg && msg.type === "ttsSpeak") {
    cfgReady
      .then(() => ttsSpeak(msg.text, msg.targetLang, msg.urgent,
        msg.word ? (typeof msg.word === "object" ? msg.word : {}) : null))
      .then((r) => sendResponse({ ok: true, b64: r.b64, mime: r.mime, cached: r.cached,
        local: r.local, voice: r.voice, lang: r.lang }))
      .catch((err) => sendResponse({
        ok: false,
        // A shed is not a failure of this request, it is the lane still
        // waiting out a rate limit, which is what "limited" already says,
        // and what the extension is in fact doing. Reporting it as the
        // generic failure would blame the provider for the pacing we chose.
        code: (err && err.shed) ? "limited" : ((err && err.code) || "failed"),
        shed: !!(err && err.shed),
        error: String(err)
      }));
    return true;
  }
});
