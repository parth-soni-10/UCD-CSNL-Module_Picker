// CSNL Module Picker - plain-stack UI primitives.
//
// Small, dependency-free enhancements that pair with ui.css:
//   - tabs: sidebar plan tools (role=tablist, arrow keys, Home/End)
//   - combobox: module search suggestions from the real committed catalogue
//   - dialog: the keyboard shortcuts sheet, with native <dialog> focus handling
//
// Everything is progressive: without this file the panels stay visible and the
// search box still filters the list through app.js. No data is invented here.
(function () {
  "use strict";

  var doc = document;

  function reducedMotion() {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  // --------------------------------------------------------------- tabs
  function initTabs() {
    var roots = doc.querySelectorAll("[data-ui-tabs]");
    Array.prototype.forEach.call(roots, function (root) {
      var tabs = Array.prototype.slice.call(root.querySelectorAll('[role="tab"]'));
      if (!tabs.length) return;
      var panels = {};
      var list = root.querySelector(".ui-tabs") || root;
      var reduced = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

      // Pill tabs: the raised pill and the faint hover pill sit behind the real
      // buttons. ui.js still owns the ARIA state, the panels and the keys; the
      // two spans only follow the tab that has aria-selected="true".
      var pill = doc.createElement("span");
      pill.className = "ui-tabs-pill";
      pill.setAttribute("aria-hidden", "true");
      var hover = doc.createElement("span");
      hover.className = "ui-tabs-hover";
      hover.setAttribute("aria-hidden", "true");
      list.insertBefore(hover, list.firstChild);
      list.insertBefore(pill, list.firstChild);
      list.classList.add("has-pill");

      function place(quiet) {
        var selected = null;
        for (var k = 0; k < tabs.length; k++) {
          if (tabs[k].getAttribute("aria-selected") === "true") {
            selected = tabs[k];
            break;
          }
        }
        // A hidden tab has no geometry to follow; the resize/font hooks place
        // it again once it is shown.
        if (!selected || !selected.offsetWidth) return;
        list.style.setProperty("--pt-x", selected.offsetLeft + "px");
        list.style.setProperty("--pt-w", selected.offsetWidth + "px");
        if (quiet && !(reduced && reduced.matches)) {
          list.classList.add("is-instant");
          window.requestAnimationFrame(function () {
            list.classList.remove("is-instant");
          });
        }
      }

      // Reading a tab's box forces a layout. While the full-screen loader
      // covers the page that layout would be extra work in the middle of boot,
      // so wait for the loader to clear and place the pill in the reveal frame.
      var bootWatch = null;
      function schedulePlace() {
        var boot = doc.getElementById("boot-screen");
        if (!boot || boot.classList.contains("done")) {
          window.requestAnimationFrame(function () {
            place(true);
          });
          return;
        }
        if (bootWatch || !window.MutationObserver) return;
        bootWatch = new window.MutationObserver(function () {
          if (!boot.classList.contains("done")) return;
          bootWatch.disconnect();
          bootWatch = null;
          window.requestAnimationFrame(function () {
            place(true);
          });
        });
        bootWatch.observe(boot, { attributes: true, attributeFilter: ["class"] });
      }

      function settle(quiet) {
        var boot = doc.getElementById("boot-screen");
        if (boot && !boot.classList.contains("done")) {
          schedulePlace();
          return;
        }
        place(quiet);
      }

      function hideHover() {
        list.classList.remove("is-hovering");
      }

      function activate(tab, focus, quiet) {
        tabs.forEach(function (t) {
          var selected = t === tab;
          t.setAttribute("aria-selected", selected ? "true" : "false");
          t.tabIndex = selected ? 0 : -1;
          var panel = panelFor(t);
          if (panel) panel.hidden = !selected;
        });
        if (focus) tab.focus();
        settle(!!quiet);
        if (root && root.dispatchEvent && typeof window.CustomEvent === "function") {
          root.dispatchEvent(new window.CustomEvent("csnl:tabchange", { bubbles: true }));
        }
      }

      function panelFor(tab) {
        var id = tab.getAttribute("aria-controls") || "";
        if (!panels[id]) panels[id] = doc.getElementById(id);
        return panels[id];
      }

      tabs.forEach(function (tab, i) {
        if (!tab.hasAttribute("tabindex")) tab.tabIndex = i === 0 ? 0 : -1;
        if (!tab.id) tab.id = root.id ? root.id + "-tab-" + i : "ui-tab-" + i;
        tab.addEventListener("click", function () {
          activate(tab, false);
        });
        tab.addEventListener("keydown", function (e) {
          var next = -1;
          if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (i + 1) % tabs.length;
          else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (i - 1 + tabs.length) % tabs.length;
          else if (e.key === "Home") next = 0;
          else if (e.key === "End") next = tabs.length - 1;
          if (next < 0) return;
          e.preventDefault();
          activate(tabs[next], true);
        });
      });

      // A faint pill follows a mouse pointer over a tab that is not already
      // chosen. Touch and pen never fire it; reduced motion shows no hover pill.
      if (window.matchMedia && window.matchMedia("(hover: hover)").matches) {
        list.addEventListener("pointermove", function (e) {
          if (e.pointerType && e.pointerType !== "mouse") return;
          var tab = e.target && e.target.closest ? e.target.closest(".ui-tab") : null;
          if (
            !tab ||
            !list.contains(tab) ||
            tab.getAttribute("aria-selected") === "true" ||
            !tab.offsetWidth ||
            (reduced && reduced.matches)
          ) {
            hideHover();
            return;
          }
          list.style.setProperty("--pt-hx", tab.offsetLeft + "px");
          list.style.setProperty("--pt-hw", tab.offsetWidth + "px");
          list.classList.add("is-hovering");
        });
        list.addEventListener("pointerleave", hideHover);
        list.addEventListener("pointerdown", hideHover);
      }

      window.addEventListener("resize", function () {
        settle(true);
      });
      if (doc.fonts && doc.fonts.ready && doc.fonts.ready.then) {
        doc.fonts.ready.then(function () {
          settle(true);
        }).catch(function () {});
      }

      // Remember the chosen tab on the root so app.js redraws do not reset it.
      root.activateTab = function (panelId) {
        var tab = tabs.filter(function (t) {
          return t.getAttribute("aria-controls") === panelId;
        })[0];
        if (tab) activate(tab, false);
      };

      activate(tabs[0], false, true);

      // A link to the suggestion form (for example from a module's report link
      // or /contact#suggest-form) opens the Suggest tab first.
      doc.addEventListener(
        "click",
        function (e) {
          var link = e.target && e.target.closest ? e.target.closest('a[href="#suggest-text"], a[href="#suggest-form"], .report-link') : null;
          if (link) root.activateTab("side-panel-suggest");
        },
        true
      );
    });

    if (location.hash === "#suggest-form") {
      var tabsRoot = doc.querySelector("[data-ui-tabs]");
      if (tabsRoot && tabsRoot.activateTab) tabsRoot.activateTab("side-panel-suggest");
    }
  }

  // ----------------------------------------------------------- combobox
  function initialsMatch(text, term) {
    var words = String(text)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(function (w) {
        return w.length >= 3;
      });
    for (var i = 0; i < words.length; i++) {
      var initials = "";
      for (var j = i; j < words.length && j < i + 4; j++) initials += words[j].charAt(0);
      if (initials.indexOf(term) === 0) return true;
    }
    return false;
  }

  function initCombobox() {
    var input = doc.getElementById("search");
    var list = doc.getElementById("search-suggest");
    if (!input || !list) return;

    var items = null;
    var loading = null;
    var active = -1;
    var matches = [];

    // app.js publishes its loaded catalogue and matching rule on
    // window.CSNLSearch. Use it when it is ready so the dropdown matches the
    // list below (title, code, description, comments); fall back to the
    // committed modules.json before the catalogue arrives.
    function appSearch() {
      var api = window.CSNLSearch;
      if (!api || typeof api.items !== "function" || typeof api.matches !== "function") return null;
      var list = api.items();
      return Array.isArray(list) && list.length ? api : null;
    }

    function loadItems() {
      if (items) return Promise.resolve(items);
      if (loading) return loading;
      var api = appSearch();
      if (api) {
        items = api.items();
        return Promise.resolve(items);
      }
      loading = fetch("modules.json")
        .then(function (res) {
          if (!res.ok) throw new Error("HTTP " + res.status);
          return res.json();
        })
        .then(function (streams) {
          items = [];
          (Array.isArray(streams) ? streams : []).forEach(function (stream) {
            (stream.courses || []).forEach(function (course) {
              var raw = String(course.name || "");
              var m = raw.match(/^(.*?)\s*\(([A-Z0-9]+)\)\s*$/i);
              items.push({
                code: m ? m[2].toUpperCase() : raw.toUpperCase(),
                title: m ? m[1] : raw,
                stream: stream.theme || "",
              });
            });
          });
          return items;
        })
        .catch(function () {
          items = [];
          return items;
        });
      return loading;
    }

    function close() {
      list.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      active = -1;
      matches = [];
    }

    function paint() {
      list.innerHTML = "";
      if (!matches.length) {
        var empty = doc.createElement("li");
        empty.className = "ui-combobox-empty";
        empty.setAttribute("role", "option");
        empty.setAttribute("aria-disabled", "true");
        empty.setAttribute("aria-selected", "false");
        empty.textContent = "No CSNL module matches that search.";
        list.appendChild(empty);
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        input.removeAttribute("aria-activedescendant");
        return;
      }
      matches.forEach(function (item, i) {
        var li = doc.createElement("li");
        li.className = "ui-combobox-option";
        li.id = "search-suggest-" + i;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", i === active ? "true" : "false");
        var title = doc.createElement("span");
        title.className = "cb-title";
        title.textContent = item.title;
        var code = doc.createElement("span");
        code.className = "cb-code";
        code.textContent = item.code;
        li.appendChild(title);
        li.appendChild(code);
        li.addEventListener("mousedown", function (e) {
          e.preventDefault();
          pick(item.code);
        });
        list.appendChild(li);
      });
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
      if (active >= 0) input.setAttribute("aria-activedescendant", "search-suggest-" + active);
      else input.removeAttribute("aria-activedescendant");
    }

    function open(term) {
      var q = term.toLowerCase().trim();
      if (!q) {
        close();
        return;
      }
      // "no exam" / "exam free" mean the Exam-free filter, handled by the list
      // below. Do not claim that no module matches.
      var core = window.CSNLCore;
      if (core && typeof core.isExamFreeSearch === "function" && core.isExamFreeSearch(q)) {
        close();
        return;
      }
      var api = appSearch();
      loadItems().then(function (all) {
        if (input.value.toLowerCase().trim() !== q) return; // typed on
        matches = all
          .filter(function (item) {
            if (api) return api.matches(item, q);
            return (
              item.code.toLowerCase().indexOf(q) !== -1 ||
              item.title.toLowerCase().indexOf(q) !== -1 ||
              (item.stream || "").toLowerCase().indexOf(q) !== -1 ||
              initialsMatch(item.title, q)
            );
          })
          .slice(0, 8);
        active = matches.length ? 0 : -1;
        paint();
      });
    }

    function pick(code) {
      var term = input.value;
      close();
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      // Let app.js render the unfiltered list, then open and flash the card.
      window.setTimeout(function () {
        var card = doc.querySelector('.course-card[data-code="' + code + '"]');
        if (!card) return;
        var theme = card.closest(".theme");
        var toggle = theme && theme.querySelector(".theme-toggle");
        if (toggle) {
          toggle.classList.remove("collapsed");
          toggle.setAttribute("aria-expanded", "true");
          var body = toggle.nextElementSibling;
          if (body) body.classList.remove("hidden");
        }
        card.classList.add("flash");
        window.setTimeout(function () {
          card.classList.remove("flash");
        }, 1500);
        card.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "center" });
      }, 120);
      return term;
    }

    input.setAttribute("role", "combobox");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-controls", list.id);
    list.setAttribute("role", "listbox");

    input.addEventListener("input", function () {
      open(input.value);
    });

    input.addEventListener("keydown", function (e) {
      if (list.hidden) {
        if (e.key === "ArrowDown" && input.value.trim()) {
          e.preventDefault();
          open(input.value);
        }
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (matches.length) {
          active = (active + 1) % matches.length;
          paint();
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (matches.length) {
          active = (active - 1 + matches.length) % matches.length;
          paint();
        }
      } else if (e.key === "Enter") {
        if (active >= 0 && matches[active]) {
          e.preventDefault();
          e.stopPropagation();
          pick(matches[active].code);
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    });

    input.addEventListener("blur", function () {
      window.setTimeout(function () {
        if (!list.contains(doc.activeElement)) close();
      }, 120);
    });

    input.addEventListener("focus", function () {
      loadItems();
    });
  }

  // ------------------------------------------------------------- dialog
  function initDialogs() {
    var dialog = doc.getElementById("shortcuts-dialog");
    var openBtn = doc.getElementById("shortcuts-btn");
    if (!dialog || !openBtn) return;

    function openDialog() {
      if (typeof dialog.showModal === "function") {
        if (!dialog.open) dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
      var close = dialog.querySelector("[data-ui-dialog-close]");
      if (close) close.focus();
    }

    function closeDialog() {
      if (typeof dialog.close === "function") {
        if (dialog.open) dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
      openBtn.focus();
    }

    openBtn.addEventListener("click", openDialog);
    Array.prototype.forEach.call(dialog.querySelectorAll("[data-ui-dialog-close]"), function (btn) {
      btn.addEventListener("click", closeDialog);
    });
    dialog.addEventListener("click", function (e) {
      if (e.target === dialog) closeDialog();
    });
    doc.addEventListener("keydown", function (e) {
      if (e.key !== "?" || e.ctrlKey || e.metaKey || e.altKey) return;
      var tag = (e.target && e.target.tagName ? e.target.tagName : "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || (e.target && e.target.isContentEditable)) return;
      e.preventDefault();
      if (dialog.open) closeDialog();
      else openDialog();
    });
  }

  function init() {
    initTabs();
    initCombobox();
    initDialogs();
  }

  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", init);
  else init();
})();
