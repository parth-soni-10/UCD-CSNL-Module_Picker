// CSNL Module Picker - quiet motion polish (plain JS, no dependencies).
//
// Three small effects, all off when prefers-reduced-motion: reduce matches:
//   - below-the-fold sections fade and slide in once on scroll, and the reveal
//     classes are removed when the fade ends so hover states are not blocked;
//   - KPI and summary numbers count up once when first seen, then finish on the
//     exact text the page wrote;
//   - in-page filter and section redraws can use the View Transitions API via
//     window.CSNLPolish.transition(), with an instant fallback when unsupported.
(function () {
  "use strict";

  var doc = document;
  var REDUCED = window.matchMedia
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;

  function reduced() {
    return !!(REDUCED && REDUCED.matches);
  }

  // --------------------------------------------------------------- view transitions
  // The caller passes the synchronous redraw. Where the API is missing, or the
  // visitor asked for less motion, the redraw still runs at once.
  function transition(update) {
    if (typeof update !== "function") return update;
    if (reduced() || typeof doc.startViewTransition !== "function") {
      return update();
    }
    try {
      var started = doc.startViewTransition(update);
      if (started && started.updateCallbackDone && started.updateCallbackDone.catch) {
        started.updateCallbackDone.catch(function () {});
      }
      return started;
    } catch (err) {
      return update();
    }
  }

  // --------------------------------------------------------------- boot gate
  // The home page shows a full-screen loader until the timings settle. Numbers
  // behind it must wait for it, or they would finish counting before anyone
  // could see them.
  var afterBoot = [];
  var bootWatch = null;

  function bootDone() {
    var boot = doc.getElementById("boot-screen");
    if (!boot) return true;
    if (boot.classList.contains("done")) return true;
    try {
      return window.getComputedStyle(boot).display === "none";
    } catch (err) {
      return false;
    }
  }

  function flushAfterBoot() {
    if (!bootDone()) return;
    var queued = afterBoot;
    afterBoot = [];
    queued.forEach(function (fn) {
      try {
        fn();
      } catch (err) {
        /* a polish effect must never break the picker */
      }
    });
  }

  function whenBootDone(fn) {
    if (bootDone()) {
      fn();
      return;
    }
    afterBoot.push(fn);
    if (bootWatch || !window.MutationObserver) return;
    var boot = doc.getElementById("boot-screen");
    if (!boot) return;
    bootWatch = new MutationObserver(flushAfterBoot);
    bootWatch.observe(boot, { attributes: true, attributeFilter: ["class", "style"] });
  }

  // --------------------------------------------------------------- scroll reveal
  var revealing = false;

  function initReveal() {
    if (reduced() || !("IntersectionObserver" in window)) return;
    var selector = [
      "main section",
      "main .panel",
      "main .doc-card",
      "main .doc-facts",
      "main .doc-note",
      "main .doc-card > h2",
    ].join(", ");
    var candidates = Array.prototype.slice.call(doc.querySelectorAll(selector));
    var seen = new Set();
    var viewport = window.innerHeight || doc.documentElement.clientHeight || 0;
    if (!viewport) return;

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          var node = entry.target;
          observer.unobserve(node);
          node.classList.add("is-revealed");

          var finished = false;
          function finish() {
            if (finished) return;
            finished = true;
            node.classList.remove("reveal", "is-revealed");
            node.removeEventListener("transitionend", onEnd);
          }
          function onEnd(ev) {
            if (ev.target === node && ev.propertyName === "opacity") finish();
          }
          node.addEventListener("transitionend", onEnd);
          // Fallback in case the transition never fires (hidden tab, no paint).
          setTimeout(finish, 700);
        });
      },
      { rootMargin: "0px 0px -6% 0px", threshold: 0.06 }
    );

    candidates.forEach(function (el) {
      if (seen.has(el)) return;
      seen.add(el);
      if (el.closest(".timetable-grid, .course-list, .boot-screen")) return;
      var rect = el.getBoundingClientRect();
      // Only sections that start below the first screen get the fade.
      if (rect.top <= viewport * 0.92) return;
      el.classList.add("reveal");
      observer.observe(el);
      revealing = true;
    });
  }

  // --------------------------------------------------------------- count-up KPIs
  var countedKeys = {};
  var countObserver = null;

  function formatNumber(value, decimals, grouped) {
    var out = Math.abs(value).toFixed(decimals);
    if (grouped) {
      var parts = out.split(".");
      parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
      out = parts.join(".");
    }
    return (value < 0 ? "-" : "") + out;
  }

  function runCountUp(el) {
    if (el.dataset.countupDone) return;
    var key = el.dataset.countupKey || "";
    if (key && countedKeys[key]) return;
    el.dataset.countupDone = "1";
    if (key) countedKeys[key] = true;

    var original = el.textContent;
    var match = /-?\d[\d,]*(?:\.\d+)?/.exec(original);
    if (!match) return;
    var target = parseFloat(match[0].replace(/,/g, ""));
    if (!isFinite(target) || target === 0 || reduced()) return;

    var prefix = original.slice(0, match.index);
    var suffix = original.slice(match.index + match[0].length);
    var decimals = (match[0].split(".")[1] || "").length;
    var grouped = match[0].indexOf(",") !== -1;
    var duration = 520;
    var started = (window.performance ? performance.now() : Date.now());
    var lastWritten = original;
    var stopped = false;

    // If the page writes its own value during the count, keep the page's text.
    var watcher = window.MutationObserver
      ? new MutationObserver(function () {
          if (el.textContent !== lastWritten) stopped = true;
        })
      : null;
    if (watcher) watcher.observe(el, { childList: true, characterData: true, subtree: true });

    function stopWithOriginal() {
      if (watcher) watcher.disconnect();
      el.textContent = original;
    }

    function frame(now) {
      if (!el.isConnected || stopped) {
        if (watcher) watcher.disconnect();
        return;
      }
      if (reduced()) {
        stopWithOriginal();
        return;
      }
      var t = Math.min(1, ((now || Date.now()) - started) / duration);
      if (t >= 1) {
        stopWithOriginal();
        return;
      }
      var eased = 1 - Math.pow(1 - t, 3);
      var text = prefix + formatNumber(target * eased, decimals, grouped) + suffix;
      lastWritten = text;
      el.textContent = text;
      window.requestAnimationFrame(frame);
    }
    window.requestAnimationFrame(frame);
  }

  function bindCountUp(el) {
    if (!el || el.dataset.countupBound) return;
    var key = el.dataset.countupKey || "";
    if (key && countedKeys[key]) return;
    el.dataset.countupBound = "1";
    if (reduced() || !("IntersectionObserver" in window)) return;

    countObserver =
      countObserver ||
      new IntersectionObserver(
        function (entries) {
          entries.forEach(function (entry) {
            if (!entry.isIntersecting) return;
            countObserver.unobserve(entry.target);
            whenBootDone(function () {
              runCountUp(entry.target);
            });
          });
        },
        { threshold: 0.35 }
      );
    countObserver.observe(el);
  }

  function scanCountUps(root) {
    if (!root || root.nodeType !== 1 && root.nodeType !== 9) return;
    var list = [];
    if (root.nodeType === 1 && root.matches && root.matches("[data-countup]")) {
      list.push(root);
    }
    if (root.querySelectorAll) {
      list = list.concat(Array.prototype.slice.call(root.querySelectorAll("[data-countup]")));
    }
    list.forEach(bindCountUp);
  }

  // --------------------------------------------------------------- lifecycle
  function init() {
    if (revealing === false) initReveal();
    scanCountUps(doc);
    if (!window.MutationObserver) return;
    var queued = [];
    var pending = 0;
    new MutationObserver(function (records) {
      Array.prototype.forEach.call(records, function (record) {
        Array.prototype.forEach.call(record.addedNodes, function (node) {
          if (node.nodeType === 1) queued.push(node);
        });
      });
      if (!queued.length || pending) return;
      pending = window.requestAnimationFrame(function () {
        pending = 0;
        var batch = queued;
        queued = [];
        batch.forEach(scanCountUps);
      });
    }).observe(doc.documentElement, { childList: true, subtree: true });
  }

  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", init);
  else init();

  window.CSNLPolish = {
    transition: transition,
    reduced: reduced,
    scanCountUps: function () {
      scanCountUps(doc);
    },
  };
})();
