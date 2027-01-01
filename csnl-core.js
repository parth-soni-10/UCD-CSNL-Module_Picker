// CSNL Module Picker - the rules the page, the plan engine and the tests share.
//
// One copy, loaded by index.html before best-plan.js and app.js, and required by
// the Node tests and the timetable harness. It holds the things that used to be
// written twice and could drift:
//
//   - how a UCD course name is read ("Title (CODE)") and how the module list is
//     read (the live service's { themes } and the committed array);
//   - the one credit total for a selection;
//   - the academic year and its label ("2026/27");
//   - the programme limits (year target, taught credits, Level 3, non-COMP);
//   - how an old saved plan is migrated to the current shape;
//   - why a module cannot be taken (full, not running, wrong semester, no
//     timetable);
//   - the page's query string, so the copied link and the address bar are built
//     once.
//
// It has no dependencies and no DOM use, so it runs unchanged in the browser,
// in a Netlify function and in `node --test`.

(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.CSNLCore = api;
})(typeof window !== "undefined" ? window : null, function () {
  "use strict";

  // ---------------------------------------------------------------------------
  // The module list
  // ---------------------------------------------------------------------------

  // A UCD course name is "Title (CODE)": the code is the LAST parenthetical
  // group, so "Artificial / Human Intelligence (COMP41760)" and a title with a
  // bracket of its own both read correctly. `code` keeps the case as written
  // (that is what the page shows); `key` is the upper-case form used to match a
  // timetable, which always upper-cases its codes.
  function parseCourseName(name) {
    var text = String(name == null ? "" : name);
    var matches = text.match(/\(([^)]+)\)/g) || [];
    var last = matches.length ? matches[matches.length - 1] : null;
    var code = last ? last.slice(1, -1).trim() : text.trim();
    var title = text.replace(/\s*\([^)]*\)\s*$/g, "").trim();
    return { title: title, code: code, key: code.toUpperCase() };
  }

  // The module list, in either shape: the committed modules.json is an array of
  // themes, the live catalogue service answers { themes, year, ... }. Both come
  // back as an array of { theme, courses }, each course carrying title/code/key.
  // A course with no readable name is dropped, so a half-written list cannot
  // reach the page as an undefined code.
  function parseCatalogue(raw) {
    var themes = Array.isArray(raw) ? raw : raw && Array.isArray(raw.themes) ? raw.themes : [];
    var out = [];
    for (var i = 0; i < themes.length; i++) {
      var theme = themes[i];
      if (!theme || typeof theme !== "object") continue;
      var courses = Array.isArray(theme.courses) ? theme.courses : [];
      var list = [];
      for (var j = 0; j < courses.length; j++) {
        var course = courses[j];
        if (!course || typeof course.name !== "string") continue;
        var parsed = parseCourseName(course.name);
        if (!parsed.key) continue;
        var copy = {};
        for (var field in course) {
          if (Object.prototype.hasOwnProperty.call(course, field)) copy[field] = course[field];
        }
        copy.title = parsed.title;
        copy.code = parsed.code;
        copy.key = parsed.key;
        list.push(copy);
      }
      out.push({ theme: theme.theme || "", courses: list });
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Credits
  // ---------------------------------------------------------------------------

  // The one credit total for a selection. A module counts once however many of
  // its offerings are ticked, and a module with no known credits adds nothing.
  // `creditsOf(code)` returns the module's credits (or 0).
  function selectionCredits(selection, creditsOf) {
    var seen = {};
    var total = 0;
    var list = Array.isArray(selection) ? selection : [];
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      var code = entry && typeof entry === "object" ? entry.code : entry;
      if (!code || seen[code]) continue;
      seen[code] = true;
      var n = Number(creditsOf ? creditsOf(code) : 0);
      if (isFinite(n) && n > 0) total += n;
    }
    return total;
  }

  // ---------------------------------------------------------------------------
  // The academic year, and the programme limits
  // ---------------------------------------------------------------------------

  // UCD advances the academic year on 1 August, when it publishes the next
  // year's module set.
  function academicYear(now) {
    var d = now instanceof Date ? now : new Date();
    return d.getMonth() >= 7 ? d.getFullYear() : d.getFullYear() - 1;
  }

  // 2026 -> "2026/27"
  function yearLabel(year) {
    var y = Math.floor(Number(year));
    if (!isFinite(y)) return "";
    return y + "/" + String((y + 1) % 100).padStart(2, "0");
  }

  // CSNL's limits, in one list: the year target, the taught part of it, and the
  // two caps. The page's rules list states the same numbers in words; a test
  // reads them back from index.html so the two cannot drift.
  var LIMITS = {
    yearTarget: 90, // a full CSNL year: 60 taught + 30 thesis
    taught: 60, // taught credits in the year
    warnLow: 60, // under this: clearly short of the year
    warnHigh: 120, // over this: clearly over-enrolled
    maxLevel3: 20, // credits at Level 3 or below
    maxNonComp: 15, // credits from modules that are not COMP coded
  };

  // ---------------------------------------------------------------------------
  // Saved plans
  // ---------------------------------------------------------------------------

  // One entry of a saved plan, in any shape the picker has ever written:
  //   "COMP30960"                     - a shared link before offerings had keys
  //   { code }                        - a saved plan with no offering yet
  //   { code, key }                   - an early field name
  //   { code, offeringKey }           - today
  // Returns { code, offeringKey } (offeringKey "" when the plan never had one),
  // or null when the entry cannot be read. `isAllowed(code)` keeps only the
  // codes on the current CSNL list.
  function migrateSelectionEntry(entry, isAllowed) {
    if (typeof entry === "string") entry = { code: entry, offeringKey: "" };
    if (!entry || typeof entry !== "object") return null;
    var code = String(entry.code == null ? "" : entry.code).trim().toUpperCase();
    if (!code) return null;
    if (typeof isAllowed === "function" && !isAllowed(code)) return null;
    var key = entry.offeringKey != null ? entry.offeringKey : entry.key;
    return { code: code, offeringKey: key == null ? "" : String(key) };
  }

  // A whole saved plan: a picker export ({ selection }) or the bare map that
  // localStorage holds ({ timetableName: [entries] }). Missing pieces are
  // filled: a string entry becomes a code entry, a missing offeringKey becomes
  // "", and a value that is not a list is dropped.
  function migrateSelection(raw, isAllowed) {
    var map = raw && typeof raw === "object" && raw.selection && typeof raw.selection === "object"
      ? raw.selection
      : raw;
    var out = {};
    if (!map || typeof map !== "object" || Array.isArray(map)) return out;
    for (var name in map) {
      if (!Object.prototype.hasOwnProperty.call(map, name)) continue;
      var list = map[name];
      if (!Array.isArray(list)) continue;
      var migrated = [];
      for (var i = 0; i < list.length; i++) {
        var entry = migrateSelectionEntry(list[i], isAllowed);
        if (entry) migrated.push(entry);
      }
      out[name] = migrated;
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // When a module cannot be taken
  // ---------------------------------------------------------------------------

  // The trimesters a class runs in. UCD uses weeks 1-12 for Autumn and 20-33 for
  // Spring; a class may publish an explicit term instead.
  function classTerms(cls) {
    if (!cls) return [];
    if (cls.term) {
      return String(cls.term)
        .split(",")
        .map(function (s) {
          return s.trim();
        })
        .filter(Boolean);
    }
    if (cls.weeks && cls.weeks.length) {
      var autumn = cls.weeks.some(function (w) {
        return w <= 12;
      });
      var spring = cls.weeks.some(function (w) {
        return w >= 13;
      });
      if (autumn && spring) return ["1", "2"];
      if (autumn) return ["1"];
      if (spring) return ["2"];
    }
    return [];
  }

  // Time of day as minutes since midnight. One copy for the page, the plan
  // engine and the timetable harness.
  function timeToMinutes(t) {
    var parts = String(t == null ? "" : t).split(":");
    return Number(parts[0]) * 60 + Number(parts[1]);
  }

  // UCD timetable rows keyed by day, start time, type and offering group.
  function offeringKey(cls) {
    return cls.day + "|" + cls.startTime + "|" + cls.type + "|" + cls.offering;
  }

  // "29 Sep 2026" -> "2026-09-29" for chronological comparison.
  var MONTH_NUM = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };
  function normDate(s) {
    var m = String(s).match(/^(\d{2}) (\w{3}) (\d{4})$/);
    if (!m) return String(s);
    return m[3] + "-" + (MONTH_NUM[m[2]] || "00") + "-" + m[1];
  }

  // Merge two classes' semester info ("1" + "2" -> "1, 2").
  function unionTerms(a, b) {
    var seen = {};
    classTerms(a).concat(classTerms(b)).forEach(function (t) {
      seen[t] = true;
    });
    var set = Object.keys(seen).sort();
    if (!set.length) return null;
    return set.join(", ");
  }

  // A module can have several classes sharing one offeringKey but differing by
  // term code (e.g. a full-year lecture in both Autumn and Spring). The UI keys
  // selections by offeringKey, so merge their weeks and date bounds.
  function normalizeTimetable(data) {
    if (!data || !Array.isArray(data.classes) || data.classes.length < 2) return data;
    var byKey = new Map();
    for (var i = 0; i < data.classes.length; i++) {
      var cls = data.classes[i];
      var key = offeringKey(cls);
      var g = byKey.get(key);
      if (!g) {
        byKey.set(key, Object.assign({}, cls, { weeks: (cls.weeks || []).slice() }));
        continue;
      }
      g.weeks = Array.from(new Set(g.weeks.concat(cls.weeks || []))).sort(function (a, b) {
        return a - b;
      });
      g.term = unionTerms(g, cls);
      if (normDate(cls.firstDate) < normDate(g.firstDate)) g.firstDate = cls.firstDate;
      if (normDate(cls.lastDate) > normDate(g.lastDate)) g.lastDate = cls.lastDate;
    }
    return Object.assign({}, data, { classes: Array.from(byKey.values()) });
  }

  // UCD publishes final sittings as timetable rows typed EXAM or EXM.
  function isExamSitting(cls) {
    var t = String((cls && cls.type) || "").toUpperCase();
    return t === "EXAM" || t === "EXM";
  }

  function moduleHasExam(data) {
    if (!data || !Array.isArray(data.classes)) return false;
    return data.classes.some(function (c) {
      return isExamSitting(c);
    });
  }

  // Two rows of the same course sharing day, time and type but differing only
  // by offering group are mutually-exclusive alternatives, not a conflict.
  function isAlternativeGroup(a, b) {
    return !!(a && b && a.type === b.type && a.day === b.day && a.startTime === b.startTime && a.endTime === b.endTime);
  }

  // The trimester(s) a module runs in: what the catalogue says, else what its
  // classes say.
  function moduleTerms(mod) {
    var sems = ((mod && mod.sems) || []).filter(Boolean).map(String);
    if (sems.length) return sems;
    var set = {};
    var classes = (mod && mod.classes) || [];
    for (var i = 0; i < classes.length; i++) {
      classTerms(classes[i]).forEach(function (t) {
        set[t] = true;
      });
    }
    return Object.keys(set).sort();
  }

  // Why a module cannot be in a full plan for this semester, in plain words, or
  // null when it can. This is the only place that decides it: the plan engine,
  // the page's plan builder and the tests all ask here.
  function moduleUnavailableReason(mod, sem) {
    if (!mod) return "has no published timetable";
    if (mod.full) return "is full";
    if (mod.running === false) return "is not running this year";
    if (sem && sem !== "all") {
      var sems = moduleTerms(mod);
      if (sems.length && sems.indexOf(String(sem)) === -1) return "does not run in Semester " + sem;
    }
    if (!mod.classes || !mod.classes.length) return "has no published timetable";
    return null;
  }

  // The sessions a student must attend for one module's classes.
  //
  // A class type (LEC, PRA, TUT, LAB...) is a required session. Classes of one
  // type under the same UCD offering number form one group: taking that
  // offering means attending every class in the group (two lectures a week,
  // say). Different offering numbers of the same type are parallel choices -
  // pick one. A class with no offering number is its own choice. The return is
  // [{ type, options: [[class, ...], ...] }], one entry per required type.
  function classSessionGroups(classes) {
    var list = Array.isArray(classes) ? classes : [];
    var byType = {};
    var order = [];
    for (var i = 0; i < list.length; i++) {
      var cls = list[i];
      if (!cls) continue;
      var type = String(cls.type || "").toUpperCase();
      if (!byType[type]) {
        byType[type] = {};
        order.push(type);
      }
      var offer =
        cls.offering != null && String(cls.offering) !== "" ? "o:" + String(cls.offering) : "c:" + i;
      if (!byType[type][offer]) byType[type][offer] = [];
      byType[type][offer].push(cls);
    }
    var sessions = [];
    for (var t = 0; t < order.length; t++) {
      var groups = byType[order[t]];
      var options = [];
      for (var key in groups) {
        if (Object.prototype.hasOwnProperty.call(groups, key)) options.push(groups[key]);
      }
      sessions.push({ type: order[t], options: options });
    }
    return sessions;
  }

  // ---------------------------------------------------------------------------
  // Module search and list filters
  // ---------------------------------------------------------------------------

  // Does a text match a search term? Plain substring, or the term as initials
  // of consecutive words ("ml" finds "Machine Learning", "ai" finds
  // "Artificial Intelligence").
  function titleMatches(text, term) {
    var t = String(text == null ? "" : text).toLowerCase();
    var q = String(term == null ? "" : term).toLowerCase();
    if (!q) return false;
    if (t.indexOf(q) !== -1) return true;
    var words = t.split(/[^a-z0-9]+/).filter(function (w) {
      return w.length >= 3;
    });
    for (var i = 0; i < words.length; i++) {
      var initials = "";
      for (var j = i; j < words.length && j < i + 4; j++) initials += words[j][0];
      if (initials.indexOf(q) === 0) return true;
    }
    return false;
  }

  // The one matching rule for the module list and the suggestion dropdown:
  // title, code, UCD description and stream-page comments, with the same
  // substring and initials matching. "statistics" must hit a module whether the
  // word sits in its title or its description.
  function searchMatches(course, term) {
    var q = String(term == null ? "" : term).toLowerCase().trim();
    if (!q || !course) return false;
    var title = course.title != null ? String(course.title) : String(course.code || "");
    if (titleMatches(title, q)) return true;
    if (String(course.code || "").toLowerCase().indexOf(q) !== -1) return true;
    return [course.description, course.comments]
      .filter(Boolean)
      .some(function (text) {
        return titleMatches(text, q);
      });
  }

  // Search phrases that mean the Exam-free chip, so "no exam" and "exam free"
  // do not come back empty.
  function isExamFreeSearch(term) {
    var q = String(term == null ? "" : term).toLowerCase().trim();
    return /^(?:no|without)\s+(?:final\s+)?exams?$/.test(q) || /^exam[-\s]?free$/.test(q);
  }

  // The module-list filters and their shareable URL token `f`.
  function defaultListFilters() {
    return { sem: "all", kind: "all", credits: "all", level: "all", nonComp: false };
  }

  // The plan-builder preference shape, shared by the page and the timetable
  // harness so both start from the same three fields.
  function defaultPlanPrefs() {
    return { noEarly: false, noFriday: false, maxPerDay: 0 };
  }

  function filtersToParam(f) {
    if (!f) return "";
    var tokens = [];
    if (f.sem === "1") tokens.push("sem-autumn");
    else if (f.sem === "2") tokens.push("sem-spring");
    else if (f.sem === "both") tokens.push("sem-both");
    if (f.kind === "core" || f.kind === "optional") tokens.push(f.kind);
    if (f.credits === "5" || f.credits === "10") tokens.push(f.credits + "cr");
    if (f.level === "4") tokens.push("level4");
    else if (f.level === "low") tokens.push("level3");
    if (f.nonComp) tokens.push("noncomp");
    return tokens.join(",");
  }

  function filtersFromParam(raw) {
    var f = defaultListFilters();
    var tokens = String(raw == null ? "" : raw).split(",");
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i].trim().toLowerCase();
      if (t === "sem-autumn") f.sem = "1";
      else if (t === "sem-spring") f.sem = "2";
      else if (t === "sem-both") f.sem = "both";
      else if (t === "core" || t === "optional") f.kind = t;
      else if (t === "5cr" || t === "10cr") f.credits = t.slice(0, -2);
      else if (t === "level4") f.level = "4";
      else if (t === "level3") f.level = "low";
      else if (t === "noncomp") f.nonComp = true;
    }
    return f;
  }

  function listFiltersActive(f) {
    var x = f || {};
    return !!(
      (x.sem && x.sem !== "all") ||
      (x.kind && x.kind !== "all") ||
      (x.credits && x.credits !== "all") ||
      (x.level && x.level !== "all") ||
      x.nonComp
    );
  }

  function coursePassesFilters(course, filters) {
    if (!course) return false;
    var f = filters || {};
    var code = String(course.code || "");
    var parts = String(course.semester || "")
      .split(",")
      .map(function (s) {
        return s.trim();
      })
      .filter(Boolean);
    if (f.sem === "1" && parts.indexOf("1") === -1) return false;
    if (f.sem === "2" && parts.indexOf("2") === -1) return false;
    if (f.sem === "both" && !(parts.indexOf("1") !== -1 && parts.indexOf("2") !== -1)) return false;
    if ((f.kind === "core" || f.kind === "optional") && course.kind !== f.kind) return false;
    if ((f.credits === "5" || f.credits === "10") && Number(course.credits) !== Number(f.credits)) return false;
    if (f.level === "4" || f.level === "low") {
      var lvl = moduleLevel(code);
      if (f.level === "4" ? lvl < 4 : lvl > 3) return false;
    }
    if (f.nonComp && code.indexOf("COMP") === 0) return false;
    return true;
  }

  // UCD's module level is the first digit of the code's number (COMP30940 ->
  // 3). One rule for cards, filters, Compare, the plan engine and the page.
  function moduleLevel(code) {
    var digits = String(code == null ? "" : code).match(/\d+/);
    return digits ? parseInt(digits[0].charAt(0), 10) : 9;
  }

  // Readable label for a module level: "Level 4", "Level 3".
  function levelLabel(code) {
    return "Level " + moduleLevel(code);
  }

  // The semester a module runs in, for plan rows. Empty sems means the
  // catalogue has no semester for it; say that instead of guessing.
  function semesterLabel(sems) {
    var list = Array.isArray(sems) ? sems.map(String).filter(Boolean) : [];
    if (!list.length) return "Semester not listed";
    if (list.indexOf("1") !== -1 && list.indexOf("2") !== -1) return "Semester 1 & 2";
    return "Semester " + list.join(", ");
  }

  // Is this text a module code shape (anything from COMP30940 to ACM40290)?
  function isModuleCode(raw) {
    return /^[A-Z]{2,5}\d{3,6}$/.test(String(raw == null ? "" : raw).trim().toUpperCase());
  }

  // Prerequisites, from the only fields the catalogue really has: the CSNL
  // streams-page comment and the UCD description. Returns what the module
  // needs, not what it is a prerequisite for. When no module code is stated,
  // `detail` keeps UCD's words (for example "statistics & calculus") and
  // `codes` stays empty, so the page can say the data is missing instead of
  // inventing a module.
  function prereqInfo(course) {
    var c = String(course && course.comments ? course.comments : "").trim();
    var d = String(course && course.description ? course.description : "").trim();
    var codes = [];
    var detail = "";
    var needs = false;
    var conditional = false;
    function add(code) {
      code = String(code || "").toUpperCase();
      if (isModuleCode(code) && codes.indexOf(code) === -1) codes.push(code);
    }
    // "Prerequisite: COMP30940 (see above)", "Prerequisites: statistics & calculus"
    var m = c.match(/\bpre-?requisites?\s*:\s*([^;]+)/i);
    if (m) {
      needs = true;
      var rest = noteText(m[1]).trim();
      var cm = rest.match(/^([A-Za-z]{2,5}\d{3,6})\b/);
      if (cm) {
        add(cm[1]);
        var after = rest.slice(cm[0].length).trim();
        // A parenthetical title after the code is not a second requirement.
        if (after && !/^\(.*\)$/.test(after)) detail = after.replace(/^[,;:\-]+\s*/, "");
      } else {
        detail = rest;
      }
    }
    // "Module has programming prerequisites"
    var gm = c.match(/\bhas\s+([A-Za-z0-9 &-]+?)\s+pre-?requisites?\b/i);
    if (gm) {
      needs = true;
      var what = gm[1].trim().toLowerCase();
      if (!detail) detail = what;
    }
    // "before taking" / "assumes" (no module code in that case)
    if (!needs && /\b(?:before taking|assumes)\b/i.test(c)) {
      needs = true;
      detail = noteText(c).replace(/^.*?\b(?:before taking|assumes)\b/i, "").trim();
    }
    // A description can state a module code as a prerequisite too (COMP47590).
    var re = /\b([A-Z]{2,5}\d{3,6})\b(?:\s*\([^)]*\))?\s+(?:is|are)\s+(?:a\s+)?pre-?requisite\s+for\s+this\s+module/gi;
    var dm;
    while ((dm = re.exec(d))) {
      needs = true;
      add(dm[1]);
    }
    if (codes.length && /\beither\b[^.]*\bor\b[^.]*\bpre-?requisite\b/i.test(d)) conditional = true;
    detail = detail.replace(/\s+/g, " ").replace(/^[,\-:\s]+|[,\-:\s]+$/g, "");
    return { needs: needs, codes: codes, detail: detail, conditional: conditional };
  }

  // Add-core plan: how many of a stream's core modules fit inside the CSNL
  // caps, given what is already selected. Stops at the first module that would
  // pass a cap and returns why, so the button never adds past a limit.
  function coreAddPlan(codes, currentCodes, infoOf) {
    function norm(code) {
      return String(code == null ? "" : code).trim().toUpperCase();
    }
    function infoFor(code) {
      if (typeof infoOf === "function") return infoOf(code);
      return infoOf && infoOf[code];
    }
    var list = Array.isArray(codes) ? codes : [];
    var current = Array.isArray(currentCodes) ? currentCodes : [];
    var have = {};
    var totals = { credits: 0, level3: 0, nonComp: 0 };
    var i;
    for (i = 0; i < current.length; i++) {
      var cur = norm(current[i]);
      if (!cur || have[cur]) continue;
      have[cur] = true;
      var curInfo = infoFor(cur);
      var curCr = Number(curInfo && curInfo.credits) || 0;
      totals.credits += curCr;
      if (moduleLevel(cur) <= 3) totals.level3 += curCr;
      if (cur.indexOf("COMP") !== 0) totals.nonComp += curCr;
    }
    var pending = [];
    for (i = 0; i < list.length; i++) {
      var code = norm(list[i]);
      if (!code || have[code]) continue;
      have[code] = true;
      pending.push(code);
    }
    var caps = [
      { key: "credits", label: "taught credit target", limit: LIMITS.taught },
      { key: "level3", label: "Level 3 cap", limit: LIMITS.maxLevel3 },
      { key: "nonComp", label: "non-COMP cap", limit: LIMITS.maxNonComp },
    ];
    var add = [];
    var stopped = null;
    for (i = 0; i < pending.length; i++) {
      var item = pending[i];
      var info = infoFor(item);
      var cr = Number(info && info.credits) || 0;
      var lvl = moduleLevel(item);
      var next = {
        credits: totals.credits + cr,
        level3: totals.level3 + (lvl <= 3 ? cr : 0),
        nonComp: totals.nonComp + (item.indexOf("COMP") === 0 ? 0 : cr),
      };
      var hit = null;
      for (var k = 0; k < caps.length; k++) {
        var cap = caps[k];
        if (next[cap.key] > cap.limit) {
          hit = {
            code: item,
            key: cap.key,
            label: cap.label,
            limit: cap.limit,
            before: totals[cap.key],
            after: next[cap.key],
            over: next[cap.key] - cap.limit,
          };
          break;
        }
      }
      if (hit) {
        stopped = hit;
        break;
      }
      add.push(item);
      totals = next;
    }
    return { add: add, total: pending.length, stopped: stopped, totals: totals };
  }

  // Plain reason for a stopped add-core run.
  function coreAddStopText(stop) {
    if (!stop) return "";
    var what = stop.key === "credits" ? "taught credits" : stop.key === "level3" ? "Level 3 credits" : "non-COMP credits";
    if (stop.before > stop.limit) return what + " already total " + stop.before + " (limit " + stop.limit + ").";
    return what + " would reach " + stop.after + " (limit " + stop.limit + ").";
  }

  // Note text from the CSNL streams page. Some notes point at a module "below"
  // or "above" on the UCD page, but no such module sits next to the card. Drop
  // the direction word only; every other word stays as UCD wrote it.
  function noteText(text) {
    var s = String(text == null ? "" : text);
    s = s.replace(/\s*\(\s*see\s+(?:below|above)\s*\)/gi, "");
    s = s.replace(/\b(see\s+[A-Z]{2,5}\d{3,6})\s+(?:below|above)\b\.?/gi, "$1.");
    s = s.replace(/\bsee\s+(?:below|above)\b\.?/gi, "");
    return s.replace(/\s+/g, " ").replace(/\s+([.,;:])/g, "$1").trim();
  }

  // ---------------------------------------------------------------------------
  // Timetable-free wording
  // ---------------------------------------------------------------------------

  // The status pill text for a set of timetable counts. "Live UCD timings" only
  // when at least one module has class rows; when every request failed it says
  // the timetables are unavailable; otherwise it says there are no live
  // timetables. `opts` carries the current semester ("1", "2" or "") and the
  // update time string.
  function timingStatus(stats, opts) {
    var live = Number(stats && stats.live) || 0;
    var failed = Number(stats && stats.failed) || 0;
    var none = Number(stats && stats.none) || 0;
    var total = Number(stats && stats.total) || 0;
    var pending = total - live - failed - none;
    var sem = opts && opts.semester ? " · Semester " + opts.semester + " now" : "";
    var out;
    if (live > 0) {
      out = "Live UCD timings · " + live + "/" + total + " modules";
      if (failed) out += " · " + failed + " failed to load";
      if (none) out += " · " + none + " no timetable yet";
      if (pending > 0) out += " · " + pending + " pending";
    } else if (total > 0 && failed >= total) {
      out = "Timetables unavailable · all " + total + " modules failed to load";
    } else if (total > 0) {
      out = "No live timetables · 0/" + total + " modules";
      if (none) out += " · " + none + " no timetable yet";
      if (failed) out += " · " + failed + " failed to load";
      if (pending > 0) out += " · " + pending + " pending";
    } else {
      out = "No live timetables";
    }
    var time = opts && opts.time ? opts.time : "";
    return out + sem + (time ? " · updated " + time : "");
  }

  // The card note for a module with no class rows. A module UCD has not
  // timetabled yet reads as "No timetable published ... yet"; a module UCD knows
  // but returns no weekly schedule for reads as that, with no guessed cause.
  // The second sentence is skipped when it already starts with the first.
  function timetableNote(data) {
    var d = data || {};
    if (d.found === false) {
      var raw = String(d.scheduleNote || d.reason || "");
      var second = raw && !/^No timetable published/i.test(raw) ? " " + raw + "." : "";
      return "No timetable published" + (d.year ? " for " + d.year : "") + " yet." + second;
    }
    return "UCD returned no weekly schedule for this module right now.";
  }

  // ---------------------------------------------------------------------------
  // The page's query string
  // ---------------------------------------------------------------------------

  // Passed modules in a share link: valid module codes only, upper-cased and
  // listed once. A malformed token is dropped, never invented.
  function passedToParam(list) {
    var items = Array.isArray(list) ? list : String(list == null ? "" : list).split(",");
    var out = [];
    var seen = {};
    for (var i = 0; i < items.length; i++) {
      var code = String(items[i] == null ? "" : items[i]).trim().toUpperCase();
      if (!isModuleCode(code) || seen[code]) continue;
      seen[code] = true;
      out.push(code);
    }
    return out.join(",");
  }

  function passedFromParam(raw) {
    var packed = passedToParam(String(raw == null ? "" : raw).split(","));
    return packed ? packed.split(",") : [];
  }

  // One builder for the page's query, so the address bar that syncUrl writes
  // and the link that copyShareLink copies cannot differ. Empty values are left
  // out; the caller escapes nothing extra.
  function pageQuery(fields) {
    var parts = [];
    var keys = Object.keys(fields || {});
    for (var i = 0; i < keys.length; i++) {
      var value = fields[keys[i]];
      if (value == null || value === "") continue;
      parts.push(keys[i] + "=" + encodeURIComponent(value));
    }
    return parts.join("&");
  }

  // ---------------------------------------------------------------------------
  // Calendar export (.ics)
  // ---------------------------------------------------------------------------
  // UCD gives a class's first and last date as dates ("10 Sep 2026" for a
  // Thursday class) plus its weekday. The weekday must be mapped to the same
  // Monday-first scale as the date, or every event lands one day late.
  var ICS_MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
  var ICS_DAY_INDEX = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

  function icsParseDate(text) {
    var m = String(text || "").match(/^(\d{2}) (\w{3}) (\d{4})$/);
    if (!m || ICS_MONTHS[m[2]] === undefined) return null;
    var d = new Date(+m[3], ICS_MONTHS[m[2]], +m[1]);
    return isNaN(d.getTime()) ? null : d;
  }

  function icsEscape(text) {
    return String(text || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
  }

  // Floating local time, shared by DTSTART, DTEND and UNTIL. RFC 5545 requires
  // a floating DTSTART to pair with a floating UNTIL, not a UTC "Z" stamp.
  function icsLocalStamp(d) {
    function p(n) { return String(n).padStart(2, "0"); }
    return "" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "T" + p(d.getHours()) + p(d.getMinutes()) + "00";
  }

  // DTSTAMP is always UTC in RFC 5545.
  function icsUtcStamp(d) {
    function p(n) { return String(n).padStart(2, "0"); }
    return "" + d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + "T" + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + "Z";
  }

  // One VEVENT for a selected class, or "" when UCD has no first date (never
  // invent one). `info` carries the module title and code; `now` and `uid` are
  // parameters so the output is deterministic in tests.
  function icsEvent(cls, info, now, uid) {
    var c = cls || {};
    var meta = info || {};
    var first = icsParseDate(c.firstDate);
    var dayIndex = ICS_DAY_INDEX[c.day];
    if (!first || dayIndex === undefined || !c.startTime || !c.endTime) return "";
    var firstMon = (first.getDay() + 6) % 7;
    var shift = (dayIndex - firstMon + 7) % 7;
    var firstClass = new Date(first.getFullYear(), first.getMonth(), first.getDate() + shift);
    var last = icsParseDate(c.lastDate);
    var lastClass = null;
    if (last) {
      var lastMon = (last.getDay() + 6) % 7;
      var back = (lastMon - dayIndex + 7) % 7;
      lastClass = new Date(last.getFullYear(), last.getMonth(), last.getDate() - back);
    }
    var startParts = String(c.startTime).split(":").map(Number);
    var endParts = String(c.endTime).split(":").map(Number);
    var dtStart = new Date(firstClass.getFullYear(), firstClass.getMonth(), firstClass.getDate(), startParts[0], startParts[1] || 0);
    var dtEnd = new Date(firstClass.getFullYear(), firstClass.getMonth(), firstClass.getDate(), endParts[0], endParts[1] || 0);
    var stamp = now || new Date();
    var typeLabel = c.typeLabel || c.type || "";
    var lines = [
      "BEGIN:VEVENT",
      "UID:" + (uid || (icsLocalStamp(stamp) + "-" + Math.random().toString(36).slice(2, 10) + "@csnl-picker")),
      "DTSTAMP:" + icsUtcStamp(stamp),
      "DTSTART:" + icsLocalStamp(dtStart),
      "DTEND:" + icsLocalStamp(dtEnd),
      "SUMMARY:" + icsEscape((meta.title || meta.code || "") + " " + typeLabel),
      "DESCRIPTION:" + icsEscape((meta.code || "") + " · " + typeLabel + " " + c.day + " " + c.startTime + "-" + c.endTime + (c.location ? " · " + c.location : "")),
      "LOCATION:" + icsEscape(c.location || ""),
    ];
    if (lastClass && lastClass > firstClass) {
      var until = new Date(lastClass.getFullYear(), lastClass.getMonth(), lastClass.getDate(), endParts[0], endParts[1] || 0);
      lines.push("RRULE:FREQ=WEEKLY;BYDAY=" + String(c.day).toUpperCase().slice(0, 2) + ";UNTIL=" + icsLocalStamp(until));
    }
    lines.push("END:VEVENT");
    return lines.join("\r\n");
  }

  return {
    parseCourseName: parseCourseName,
    parseCatalogue: parseCatalogue,
    selectionCredits: selectionCredits,
    academicYear: academicYear,
    yearLabel: yearLabel,
    LIMITS: LIMITS,
    migrateSelectionEntry: migrateSelectionEntry,
    migrateSelection: migrateSelection,
    classTerms: classTerms,
    timeToMinutes: timeToMinutes,
    normDate: normDate,
    offeringKey: offeringKey,
    normalizeTimetable: normalizeTimetable,
    isExamSitting: isExamSitting,
    moduleHasExam: moduleHasExam,
    isAlternativeGroup: isAlternativeGroup,
    moduleTerms: moduleTerms,
    moduleUnavailableReason: moduleUnavailableReason,
    classSessionGroups: classSessionGroups,
    titleMatches: titleMatches,
    searchMatches: searchMatches,
    isExamFreeSearch: isExamFreeSearch,
    defaultListFilters: defaultListFilters,
    defaultPlanPrefs: defaultPlanPrefs,
    filtersToParam: filtersToParam,
    filtersFromParam: filtersFromParam,
    listFiltersActive: listFiltersActive,
    coursePassesFilters: coursePassesFilters,
    timingStatus: timingStatus,
    timetableNote: timetableNote,
    noteText: noteText,
    moduleLevel: moduleLevel,
    levelLabel: levelLabel,
    semesterLabel: semesterLabel,
    isModuleCode: isModuleCode,
    prereqInfo: prereqInfo,
    coreAddPlan: coreAddPlan,
    coreAddStopText: coreAddStopText,
    passedToParam: passedToParam,
    passedFromParam: passedFromParam,
    pageQuery: pageQuery,
    icsEvent: icsEvent,
  };
});
