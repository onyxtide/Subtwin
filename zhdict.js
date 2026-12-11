// zhdict.js: the Chinese dictionary behind the word card (service worker side).
//
// Data: vendor/zhdict/<n>.json, built by tools/build-zhdict.py from
//   CC-CEDICT (CC BY-SA 4.0, https://cc-cedict.org) for word entries, and
//   Make Me a Hanzi (LGPL-3.0+, https://github.com/skishore/makemeahanzi) for
//   per-character meaning, components and etymology hints.
// Shards load on demand from the extension package and stay cached in memory,
// so a lookup costs one small file read the first time a first character is met.
(function () {
  "use strict";
  const SHARDS = 64;
  const CACHE_MAX = 24;
  const cache = new Map();                 // shard index -> Promise<shard>
  const IDC = /[⿰-⿿？?]/;    // ideographic description chars, "？"
  const isHan = (ch) => /[㐀-鿿豈-﫿]|[\u{20000}-\u{3134F}]/u.test(ch);

  function shard(ch) {
    const n = ch.codePointAt(0) % SHARDS;
    if (cache.has(n)) {
      const p = cache.get(n);
      cache.delete(n);
      cache.set(n, p);                     // LRU: most recent last
      return p;
    }
    const p = fetch(chrome.runtime.getURL("vendor/zhdict/" + n + ".json"))
      .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .catch(() => { cache.delete(n); return { w: {}, c: {}, failed: true }; });
    cache.set(n, p);
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return p;
  }

  // Word entries: [{py, defs:[...]}]; follows a traditional form to its
  // simplified one. Returns { entries, simp }.
  async function wordEntries(word) {
    if (!word) return { entries: [], simp: word };
    let s = await shard(word);
    let rows = s.w[word];
    let simp = word;
    if (typeof rows === "string") {
      // 841 pointers in the data lead to a simplified form that has no entry
      // of its own (一塊兒 -> 一块儿): then the word is looked up as itself
      // (and the caller's prefix search finds 一塊), not reported as the
      // missing form.
      const s2 = await shard(rows);
      if (Array.isArray(s2.w[rows])) { simp = rows; rows = s2.w[rows]; }
      else rows = null;
    }
    if (!Array.isArray(rows)) return { entries: [], simp };
    const entries = rows.map((r) => ({ py: r[0], defs: String(r[1]).split("/") }));
    // Common readings first: capitalised pinyin marks names (surnames,
    // dynasties, places), which are rarely what a subtitle means.
    const proper = (e) => (/^[A-ZĀÁǍÀĒÉĚÈŌÓǑÒ]/.test(e.py) ? 1 : 0);
    entries.sort((a, b) => proper(a) - proper(b));
    return { entries, simp };
  }

  async function charInfo(ch) {
    const s = await shard(ch);
    const r = s.c[ch];
    if (!r) return null;
    return {
      def: r[0] || "", decomp: r[1] || "", radical: r[2] || "",
      etym: r[3] ? { type: r[3], hint: r[4] || "", phonetic: r[5] || "", semantic: r[6] || "" } : null
    };
  }

  // A CC-CEDICT gloss as a component's meaning: without its markup
  // ("CL:個|个[ge4]", "surname X", "門|门[men2]" cross-references).
  function cleanGloss(def) {
    let d = String(def || "");
    if (/^(CL:|surname\b|variant of\b|old variant of\b|used in\b)/i.test(d)) return "";
    d = d.replace(/[^\s|]+\|([^\s[]+)\[[^\]]*\]/g, "$1").replace(/\[[a-z0-9 ]+\]/gi, "");
    return d.trim();
  }
  function shortDef(def) {
    return String(def || "").split(/[;,]/)[0].trim();
  }

  async function lookup(word) {
    // Code points, not UTF-16 halves: a word ending in an Extension B-G
    // character was cut in the middle of it.
    word = [...String(word || "").trim()].slice(0, 24).join("");
    const chars = [...new Set([...word].filter(isHan))].slice(0, 6);
    if (!chars.length) return { word, entries: [], chars: [] };
    let whole = await wordEntries(word);
    let head = word;
    // A segment the dictionary lacks (明白了, 走过去) usually starts with a word
    // it has: show the longest such prefix.
    for (let n = [...word].length - 1; !whole.entries.length && n >= 2; n--) {
      const pre = [...word].slice(0, n).join("");
      const we = await wordEntries(pre);
      if (we.entries.length) { whole = we; head = pre; }
    }
    const out = await Promise.all(chars.map(async (c) => {
      const [we, info] = await Promise.all([wordEntries(c), charInfo(c)]);
      // Info for a traditional character often lives under its simplified twin.
      let ci = info;
      if (!ci && we.simp && we.simp !== c) ci = await charInfo(we.simp);
      const parts = [];
      if (ci && ci.decomp) {
        for (const p of new Set([...ci.decomp])) {
          if (IDC.test(p) || p === c || !isHan(p) && !/[⺀-⿟㇀-㇯]/.test(p)) continue;
          parts.push(p);
          if (parts.length >= 4) break;
        }
      }
      const partInfo = await Promise.all(parts.map(async (p) => {
        const [pi0, pe] = await Promise.all([charInfo(p), wordEntries(p)]);
        // A traditional component's meaning often lives under its simplified twin.
        const pi = pi0 || (pe.simp && pe.simp !== p ? await charInfo(pe.simp) : null);
        return {
          c: p,
          py: pe.entries[0] ? pe.entries[0].py.toLowerCase() : "",
          def: shortDef((pi && pi.def) || cleanGloss(pe.entries[0] && pe.entries[0].defs[0]) || "")
        };
      }));
      return { c, readings: we.entries, info: ci, parts: partInfo };
    }));
    return { word, head, simp: whole.simp, entries: whole.entries, chars: out };
  }

  self.YTDS_ZHDICT = { lookup };
})();
