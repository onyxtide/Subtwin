// What's new page: the extension opens it as /updated?ver=1.10.0&lang=en|zh.
// Shows the section for the reader's language; English when unknown.
(function () {
  "use strict";
  var TITLES = { en: "What's new in Subtwin 1.10", zh: "Subtwin 1.10 版新功能" };
  function pick(lang) {
    lang = lang === "zh" ? "zh" : "en";
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    document.title = TITLES[lang];
    document.querySelectorAll("section.upd").forEach(function (s) {
      s.hidden = s.getAttribute("data-lang") !== lang;
    });
    document.querySelectorAll(".langs a").forEach(function (a) {
      if (a.getAttribute("data-lang") === lang) a.setAttribute("aria-current", "true");
      else a.removeAttribute("aria-current");
    });
    return lang;
  }
  var params = new URLSearchParams(location.search);
  var raw = (params.get("lang") || navigator.language || "en").toLowerCase();
  pick(raw.indexOf("zh") === 0 ? "zh" : "en");
  document.querySelectorAll(".langs a").forEach(function (a) {
    a.addEventListener("click", function (e) {
      e.preventDefault();
      var lang = pick(a.getAttribute("data-lang"));
      params.set("lang", lang);
      history.replaceState(null, "", location.pathname + "?" + params.toString());
    });
  });
})();
