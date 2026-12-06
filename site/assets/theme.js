// Light and dark mode for every Vantyx page. Dark by default; the visitor's pick is remembered.
// Loaded in <head> so the right theme is set before the first paint. Any [data-theme-toggle] button flips it; a page
// without one gets a toggle added to its header nav (or a small floating one).
(function () {
  var d = document.documentElement, KEY = "vx-theme";
  function saved() { try { var v = localStorage.getItem(KEY); return v === "dark" || v === "light" ? v : null; } catch (e) { return null; } }
  function apply(t) {
    t = t || "dark";
    d.setAttribute("data-theme", t); d.style.colorScheme = t;
    var bs = document.querySelectorAll("[data-theme-toggle]");
    for (var i = 0; i < bs.length; i++) { bs[i].setAttribute("aria-pressed", t === "dark"); bs[i].setAttribute("aria-label", t === "dark" ? "Switch to light mode" : "Switch to dark mode"); bs[i].title = bs[i].getAttribute("aria-label"); }
  }
  apply(saved());
  function flip() { var t = d.getAttribute("data-theme") === "dark" ? "light" : "dark"; try { localStorage.setItem(KEY, t); } catch (e) {} apply(t); }
  var ICON = '<svg class="moon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M13.5 9.6A5.6 5.6 0 0 1 6.4 2.5a5.6 5.6 0 1 0 7.1 7.1Z"/></svg>' +
    '<svg class="sun" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><circle cx="8" cy="8" r="3"/><path d="M8 1v1.6M8 13.4V15M1 8h1.6M13.4 8H15M3 3l1.1 1.1M11.9 11.9 13 13M3 13l1.1-1.1M11.9 4.1 13 3"/></svg>';
  function ready() {
    if (!document.querySelector("[data-theme-toggle]")) {
      var b = document.createElement("button"); b.type = "button"; b.className = "tt"; b.setAttribute("data-theme-toggle", "");
      var nav = document.querySelector("header nav"); if (nav) nav.appendChild(b); else { b.className += " float"; document.body.appendChild(b); }
    }
    var bs = document.querySelectorAll("[data-theme-toggle]");
    for (var i = 0; i < bs.length; i++) { if (!bs[i].innerHTML.trim()) bs[i].innerHTML = ICON; bs[i].addEventListener("click", flip); }
    apply(saved());
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready); else ready();
})();
