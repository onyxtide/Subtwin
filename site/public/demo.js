// Small interactive demo of the Subtwin subtitle overlay. No tracking, no network.
(function () {
  var DATA = {
    zh: {
      // [text, pinyin or "" when the word is already known]
      words: [["这个", ""], ["电影", "diànyǐng"], ["很", ""], ["好看", "hǎokàn"], ["，", ""], ["我们", ""], ["再", ""], ["看", ""], ["一遍", "yí biàn"], ["吧", ""], ["。", ""]],
      tr: "This movie is really good, let's watch it again.",
      cards: {
        "电影": ["diàn yǐng", "movie; film", "电 diàn · electricity  +  影 yǐng · image"],
        "好看": ["hǎo kàn", "good-looking; good to watch", "好 hǎo · good  +  看 kàn · to look"],
        "一遍": ["yí biàn", "once through; one more time", "一 yī · one  +  遍 biàn · a time, a pass"]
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
    }
  };

  var subs = document.getElementById("subs");
  var card = document.getElementById("card");
  if (!subs || !card) return;

  function showCard(lang, word, el) {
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
  }

  function render(lang) {
    var d = DATA[lang];
    subs.innerHTML = "";
    var line1 = document.createElement("div");
    line1.className = "line orig" + (lang === "zh" ? " zh" : "");
    d.words.forEach(function (w) {
      var hasCard = !!d.cards[w[0]];
      var el;
      if (w[1]) {
        el = document.createElement("ruby");
        el.appendChild(document.createTextNode(w[0]));
        var rt = document.createElement("rt");
        rt.textContent = w[1];
        el.appendChild(rt);
      } else {
        el = document.createElement("span");
        el.textContent = w[0];
      }
      if (hasCard) {
        el.className = "w";
        el.tabIndex = 0;
        el.addEventListener("mouseenter", function () { showCard(lang, w[0], el); });
        el.addEventListener("focus", function () { showCard(lang, w[0], el); });
        el.addEventListener("click", function () { showCard(lang, w[0], el); });
      }
      line1.appendChild(el);
    });
    var line2 = document.createElement("div");
    line2.className = "line tr";
    line2.textContent = d.tr;
    subs.appendChild(line1);
    subs.appendChild(line2);
    var first = subs.querySelectorAll(".w")[0];
    showCard(lang, d.first, first);
  }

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
