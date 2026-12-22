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
    moduleTerms: moduleTerms,
    moduleUnavailableReason: moduleUnavailableReason,
    classSessionGroups: classSessionGroups,
    timingStatus: timingStatus,
    timetableNote: timetableNote,
    pageQuery: pageQuery,
  };
});
