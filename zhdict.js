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
      .then((r) => r.json())
      .catch(() => { cache.delete(n); return { w: {}, c: {} }; });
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
      simp = rows;
      s = await shard(simp);
      rows = s.w[simp];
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

  function shortDef(def) {
    return String(def || "").split(/[;,]/)[0].trim();
  }

  async function lookup(word) {
    word = String(word || "").trim().slice(0, 24);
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
        const [pi, pe] = await Promise.all([charInfo(p), wordEntries(p)]);
        return {
          c: p,
          py: pe.entries[0] ? pe.entries[0].py.toLowerCase() : "",
          def: shortDef((pi && pi.def) || (pe.entries[0] && pe.entries[0].defs[0]) || "")
        };
      }));
      return { c, readings: we.entries, info: ci, parts: partInfo };
    }));
    return { word, head, simp: whole.simp, entries: whole.entries, chars: out };
  }

  self.YTDS_ZHDICT = { lookup };
})();
