// Small interactive demo of the Subtwin subtitle overlay. No tracking, no network.
(function () {
  var DATA = {
    zh: {
      // [text, pinyin or "" when the word is already known]
      words: [["这个", ""], ["电影", "diànyǐng"], ["很", ""], ["好看", "hǎokàn"], ["。", ""]],
      tr: "This movie is really good.",
      cards: {
        "电影": ["diàn yǐng", "movie; film", "电 diàn · electricity  +  影 yǐng · image"],
        "好看": ["hǎo kàn", "good-looking; good to watch", "好 hǎo · good  +  看 kàn · to look"]
      },
      first: "电影"
    },
    es: {
      words: [["Esta", ""], [" ", ""], ["película", ""], [" ", ""], ["es", ""], [" ", ""], ["buenísima", ""], [". ¿Otra ", ""], ["vez", ""], ["?", ""]],
      tr: "This movie is so good. Again?",
      cards: {
        "película": ["pe·LÍ·cu·la", "movie; film", "feminine noun · la película"],
        "buenísima": ["bue·NÍ·si·ma", "really good, great", "bueno + -ísimo (very)"],
        "vez": ["VEZ", "time, occasion", "otra vez · again"]
      },
      first: "película"
    },
    ja: {
      words: [["この", ""], ["映画", "eiga"], ["、", ""], ["本当に", "hontō ni"], ["いいね。", ""]],
      tr: "This movie is really good.",
      cards: {
        "映画": ["eiga · えいが", "movie; film", "映 ei · to reflect  +  画 ga · picture"],
        "本当に": ["hontō ni · ほんとうに", "really, truly", "本当 hontō · truth  +  に ni"]
      },
      first: "映画"
    },
    ko: {
      words: [["이", ""], [" ", ""], ["영화", "yeonghwa"], [" ", ""], ["정말", "jeongmal"], [" ", ""], ["재밌다", "jaemitda"], [".", ""]],
      tr: "This movie is really fun.",
      cards: {
        "영화": ["yeonghwa", "movie; film", "Sino-Korean word, 映畫"],
        "정말": ["jeongmal", "really, truly", "adverb"],
        "재밌다": ["jaemitda", "is fun, is interesting", "short for 재미있다"]
      },
      first: "영화"
    },
    ru: {
      words: [["Этот", ""], [" ", ""], ["фильм", "film"], [" ", ""], ["очень", ""], [" ", ""], ["хороший", "khoroshiy"], [".", ""]],
      tr: "This movie is really good.",
      cards: {
        "фильм": ["film", "movie; film", "masculine noun"],
        "хороший": ["khoroshiy", "good", "adjective, masculine"]
      },
      first: "хороший"
    },
    hi: {
      words: [["यह", ""], [" ", ""], ["फ़िल्म", "film"], [" ", ""], ["बहुत", ""], [" ", ""], ["अच्छी", "acchī"], [" है।", ""]],
      tr: "This movie is really good.",
      cards: {
        "फ़िल्म": ["film", "movie; film", "feminine noun"],
        "अच्छी": ["acchī", "good", "अच्छा acchā · feminine form"]
      },
      first: "अच्छी"
    },
    el: {
      words: [["Αυτή", ""], [" η ", ""], ["ταινία", "tainia"], [" είναι ", ""], ["πολύ", ""], [" ", ""], ["καλή", "kali"], [".", ""]],
      tr: "This movie is really good.",
      cards: {
        "ταινία": ["tainia", "movie; film", "feminine noun · η ταινία"],
        "καλή": ["kali", "good", "καλός · feminine form"]
      },
      first: "ταινία"
    }
  };

  var subs = document.getElementById("subs");
  var card = document.getElementById("card");
  if (!subs || !card) return;

  var current = null;
  function showCard(lang, word, el) {
    current = el;
    var c = DATA[lang].cards[word];
    if (!c) return;
    document.getElementById("cardWord").textContent = word;
    document.getElementById("cardRead").textContent = c[0];
    document.getElementById("cardMean").textContent = c[1];
    document.getElementById("cardExtra").textContent = c[2];
    var active = subs.querySelectorAll(".w.on");
    for (var i = 0; i < active.length; i++) active[i].classList.remove("on");
    if (el) el.classList.add("on");
    card.classList.add("show");
    if (document.getElementById("cardKnown")) syncButtons();
  }

  function render(lang) {
    var d = DATA[lang];
    subs.innerHTML = "";
    var line1 = document.createElement("div");
    var hasReading = d.words.some(function (w) { return !!w[1]; });
    line1.className = "line orig" + (hasReading ? " zh" : "");
    d.words.forEach(function (w) {
      // Whitespace stays plain text so the browser keeps the space.
      var parts = w[0].match(/^(\s*)([\s\S]*?)(\s*)$/);
      if (parts[1]) line1.appendChild(document.createTextNode(parts[1]));
      if (!parts[2]) return;
      var text = parts[2];
      // Every token is a column (reading over word) so all words share one baseline.
      var el = document.createElement("span");
      el.className = "tok";
      var rt = document.createElement("span");
      rt.className = "rd";
      rt.textContent = w[1] || "\u00a0";
      if (!w[1]) rt.setAttribute("aria-hidden", "true");
      var base = document.createElement("span");
      base.className = "b";
      base.textContent = text;
      el.appendChild(rt);
      el.appendChild(base);
      if (d.cards[w[0]]) {
        el.className += " w";
        el.tabIndex = 0;
        el.addEventListener("mouseenter", function () { showCard(lang, w[0], el); });
        el.addEventListener("focus", function () { showCard(lang, w[0], el); });
        el.addEventListener("click", function () { showCard(lang, w[0], el); });
      }
      line1.appendChild(el);
      if (parts[3]) line1.appendChild(document.createTextNode(parts[3]));
    });
    var line2 = document.createElement("div");
    line2.className = "line tr";
    line2.textContent = d.tr;
    subs.appendChild(line1);
    subs.appendChild(line2);
    var first = subs.querySelectorAll(".w")[0];
    showCard(lang, d.first, first);
  }

  // Known / To study on the card, like the extension: only these buttons mark a word.
  function syncButtons() {
    var known = current && current.classList.contains("known");
    var study = current && current.classList.contains("study");
    document.getElementById("cardKnown").classList.toggle("on", !!known);
    document.getElementById("cardStudy").classList.toggle("on", !!study);
  }
  document.getElementById("cardKnown").addEventListener("click", function () {
    if (!current) return;
    current.classList.toggle("known");
    current.classList.remove("study");
    syncButtons();
  });
  document.getElementById("cardStudy").addEventListener("click", function () {
    if (!current) return;
    current.classList.toggle("study");
    current.classList.remove("known");
    syncButtons();
  });

  var tabs = document.querySelectorAll(".switch button");
  for (var i = 0; i < tabs.length; i++) {
    tabs[i].addEventListener("click", function (e) {
      for (var j = 0; j < tabs.length; j++) tabs[j].setAttribute("aria-selected", "false");
      e.currentTarget.setAttribute("aria-selected", "true");
      render(e.currentTarget.getAttribute("data-lang"));
    });
  }
  render("zh");
})();

// Copy buttons next to the email addresses (mailto does not open for everyone).
(function () {
  var btns = document.querySelectorAll(".copy[data-copy]");
  for (var i = 0; i < btns.length; i++) {
    btns[i].addEventListener("click", function (e) {
      var b = e.currentTarget, text = b.getAttribute("data-copy");
      var done = function () { b.textContent = "Copied"; b.classList.add("done"); setTimeout(function () { b.textContent = "Copy"; b.classList.remove("done"); }, 1600); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () {});
    });
  }
})();
