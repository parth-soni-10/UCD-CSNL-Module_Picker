// CSNL best-plan engine - one click, the best plan for the student.
//
// Pure and dependency-free: it takes the student's situation as data and
// returns the best plan, a second plan when two are equally good, and the one
// rule that blocks a complete plan when none exists. app.js reads the page and
// feeds it here; tests/best-plan.test.mjs feeds it fixtures.
//
// Order of what "best" means, highest first:
//   1. it meets every CSNL programme rule (20 credits at level 3 or below,
//      15 credits from non-COMP modules, exactly the credits still needed)
//   2. it includes every module the student still needs
//   3. it has the fewest timetable clashes
//   4. it keeps the fewest class hours
//   5. it avoids modules that are full or not running this semester
//      (5 is a hard filter: such modules are never in a plan)
//
// Input:
//   { programme, semester: "1"|"2"|"all", targetCredits,
//     needed: [code], passed: [code],
//     modules: [{ code, title, credits, level, sems: ["1","2"], core,
//                 full: bool, running: bool, classes: [{ day, startTime,
//                 endTime, type, weeks, term }] }] }
//
// Output:
//   { ok, complete, plan, alternate, tie, missing: [{code, reason}],
//     blockingRule, required: [...], target, availableCredits,
//     stats: { credits, hours, minutes, clashes, days, modules } }

(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.CSNLBestPlan = api;
})(typeof window !== "undefined" ? window : null, function () {
  "use strict";

  // The programme limits come from the one list in csnl-core.js, which the page
  // and the tests read too.
  var core = typeof module === "object" && module.exports
    ? require("./csnl-core.js")
    : typeof window !== "undefined" ? window.CSNLCore : null;
  if (!core) throw new Error("best-plan.js needs csnl-core.js, loaded first");
  var MAX_LEVEL3 = core.LIMITS.maxLevel3;
  var MAX_NON_COMP = core.LIMITS.maxNonComp;
  var TAUGHT_TARGET = core.LIMITS.taught;
  var NODE_BUDGET = 120000;
  var TIME_BUDGET_MS = 300;
  var MAX_CLASHES = 3;
  var DATA_VERSION = 3;
  var EXAM_TYPES = { EXAM: true, EXM: true };

  function upCode(code) {
    return String(code || "").trim().toUpperCase();
  }

  function minutes(time) {
    var parts = String(time || "").split(":");
    var h = parseInt(parts[0], 10);
    var m = parseInt(parts[1], 10);
    if (!isFinite(h) || !isFinite(m)) return NaN;
    return h * 60 + m;
  }

  // The trimester rule is the one in csnl-core.js, shared with the page.
  var classTerms = core.classTerms;

  function isExamSitting(cls) {
    return EXAM_TYPES[String((cls && cls.type) || "").toUpperCase()] === true;
  }

  // Same rule the weekly timetable uses:
  //   - a sitting never clashes with a teaching class (a final is held outside
  //     the teaching weeks, and UCD labels the row with a week of its own);
  //   - two SITTINGS clash when the day, the time and the trimester match. A
  //     student cannot sit two finals at once, so this is an ordinary clash and
  //     it stops a plan being complete. Week labels are ignored: each sitting
  //     carries its own module's week number (COMP40370 "week 6, week 11"
  //     against COMP47970 "week 33", both Wed 13:00), so comparing them would
  //     never match;
  //   - two teaching classes clash on day, overlapping times and a shared week,
  //     and classes in different trimesters never overlap.
  function classesClash(a, b) {
    if (!a || !b || a.day !== b.day) return false;
    var sittingA = isExamSitting(a);
    var sittingB = isExamSitting(b);
    if (sittingA !== sittingB) return false;
    var ta = classTerms(a);
    var tb = classTerms(b);
    if (ta.length && tb.length && !ta.some(function (t) { return tb.indexOf(t) !== -1; })) return false;
    var s1 = minutes(a.startTime);
    var e1 = minutes(a.endTime);
    var s2 = minutes(b.startTime);
    var e2 = minutes(b.endTime);
    if (!isFinite(s1) || !isFinite(e1) || !isFinite(s2) || !isFinite(e2)) return false;
    if (Math.max(s1, s2) >= Math.min(e1, e2)) return false;
    if (sittingA && sittingB) return true;
    var wa = a.weeks && a.weeks.length ? a.weeks : null;
    var wb = b.weeks && b.weeks.length ? b.weeks : null;
    if (wa && wb) {
      return wa.some(function (w) {
        return wb.indexOf(w) !== -1;
      });
    }
    return true;
  }

  // A module has one required session per class type (LEC, PRA, TUT...).
  // Each session picks one offering; every class in that offering is attended.
  var sessionGroupsOf = core.classSessionGroups;
  var sessionCache = typeof WeakMap === "function" ? new WeakMap() : null;
  function sessionsOf(mod) {
    if (!sessionCache) return sessionGroupsOf(mod.classes);
    var hit = sessionCache.get(mod);
    if (!hit) {
      hit = sessionGroupsOf(mod.classes);
      sessionCache.set(mod, hit);
    }
    return hit;
  }

  function optionClashes(option, chosen) {
    for (var i = 0; i < option.length; i++) {
      for (var k = 0; k < chosen.length; k++) {
        if (classesClash(chosen[k], option[i])) return true;
      }
    }
    return false;
  }

  // Can one offering be picked for every required session of these modules
  // with no clash between any of the chosen classes?
  function sessionsAssignable(mods) {
    var queue = [];
    for (var m = 0; m < mods.length; m++) {
      var sessions = sessionsOf(mods[m]);
      for (var s = 0; s < sessions.length; s++) queue.push(sessions[s]);
    }
    var chosen = [];
    function walk(i) {
      if (i === queue.length) return true;
      var options = queue[i].options;
      for (var o = 0; o < options.length; o++) {
        var option = options[o];
        if (optionClashes(option, chosen)) continue;
        for (var c = 0; c < option.length; c++) chosen.push(option[c]);
        if (walk(i + 1)) return true;
        for (var c2 = 0; c2 < option.length; c2++) chosen.pop();
      }
      return false;
    }
    return walk(0);
  }

  // Two modules can be taken together when every required session of both can
  // be assigned an offering with no clash.
  function modulesCompatible(a, b) {
    return sessionsAssignable([a, b]);
  }

  function optionMinutes(option) {
    var seen = {};
    var total = 0;
    for (var i = 0; i < option.length; i++) {
      var cls = option[i];
      if (EXAM_TYPES[String(cls.type || "").toUpperCase()]) continue;
      var s = minutes(cls.startTime);
      var e = minutes(cls.endTime);
      if (!isFinite(s) || !isFinite(e) || e <= s) continue;
      var key = [cls.type || "", cls.day || "", cls.startTime, cls.endTime].join("|");
      if (seen[key]) continue;
      seen[key] = true;
      total += e - s;
    }
    return total;
  }

  // Weekly contact time: for each required session, the lightest offering
  // (a student attends one offering, and every class in it).
  function contactMinutes(mod) {
    var sessions = sessionGroupsOf(mod.classes);
    var total = 0;
    for (var s = 0; s < sessions.length; s++) {
      var best = Infinity;
      var options = sessions[s].options;
      for (var o = 0; o < options.length; o++) {
        var mins = optionMinutes(options[o]);
        if (mins < best) best = mins;
      }
      if (isFinite(best)) total += best;
    }
    return total;
  }

  var termsOf = core.moduleTerms;

  function levelOf(code) {
    var digits = String(code).match(/\d+/);
    return digits ? parseInt(digits[0].charAt(0), 10) : 9;
  }

  // Why a module cannot be in a full plan for this semester, in plain words.
  // The rule is written once, in csnl-core.js; the page's plan builder asks the
  // same function, so the two cannot disagree about which modules are out.
  var unavailableReason = core.moduleUnavailableReason;

  function normalizeModule(raw, sem) {
    var code = upCode(raw && raw.code);
    var mod = {
      code: code,
      title: (raw && raw.title) || code,
      credits: Math.max(0, Number(raw && raw.credits) || 0),
      level: raw && raw.level != null ? Number(raw.level) : levelOf(code),
      core: !!(raw && raw.core),
      sems: ((raw && raw.sems) || []).map(String),
      classes: (raw && raw.classes) || [],
      full: !!(raw && raw.full),
      running: raw && raw.running === false ? false : true,
    };
    mod.reason = unavailableReason(mod, sem);
    mod.terms = termsOf(mod);
    mod.minutes = contactMinutes(mod);
    mod.needed = false;
    return mod;
  }

  function statsOf(mods, clashes, complete) {
    var minutesTotal = 0;
    var credits = 0;
    var days = {};
    for (var i = 0; i < mods.length; i++) {
      minutesTotal += mods[i].minutes;
      credits += mods[i].credits;
      for (var j = 0; j < mods[i].classes.length; j++) {
        var d = mods[i].classes[j].day;
        if (d) days[d] = true;
      }
    }
    return {
      modules: mods,
      credits: credits,
      minutes: minutesTotal,
      hours: Math.round((minutesTotal / 60) * 10) / 10,
      clashes: clashes,
      days: Object.keys(days).length,
      complete: !!complete,
    };
  }

  // The limits cover the whole year, so credits already passed count too.
  function rulesViolation(mods, passedTotals) {
    var l3 = passedTotals.level3;
    var nonComp = passedTotals.nonComp;
    for (var i = 0; i < mods.length; i++) {
      if (mods[i].level <= 3) l3 += mods[i].credits;
      if (mods[i].code.indexOf("COMP") !== 0) nonComp += mods[i].credits;
    }
    if (l3 > MAX_LEVEL3) return "Level 3";
    if (nonComp > MAX_NON_COMP) return "Non-COMP";
    return null;
  }

  function codeKey(mods) {
    return mods
      .map(function (m) {
        return m.code;
      })
      .sort()
      .join(",");
  }

  // Can every required session of every module be given an offering with no
  // clash at all? Pairwise compatibility is not enough for this, so the picked
  // plan is verified the same way the timetable applies it.
  function assignmentExists(mods) {
    return sessionsAssignable(mods);
  }

  function findBestPlan(input) {
    input = input || {};
    var started = Date.now();
    var sem = String(input.semester || "all");
    var target = Math.max(0, Math.round(Number(input.targetCredits)));
    if (!isFinite(target)) target = TAUGHT_TARGET;

    var passed = {};
    var passedTotals = { level3: 0, nonComp: 0 };
    function notePassed(code, credits, level) {
      code = upCode(code);
      if (!code) return;
      passed[code] = true;
      if (credits > 0) {
        if (level <= 3) passedTotals.level3 += credits;
        if (code.indexOf("COMP") !== 0) passedTotals.nonComp += credits;
      }
    }
    // passedModules carries credits and level; passed is just codes.
    (input.passedModules || []).forEach(function (m) {
      if (!m) return;
      notePassed(m.code, Number(m.credits) || 0, m.level != null ? Number(m.level) : levelOf(m.code));
    });
    (input.passed || []).forEach(function (code) {
      if (!passed[upCode(code)]) notePassed(code, 0, levelOf(code));
    });

    var needed = [];
    (input.needed || []).forEach(function (code) {
      code = upCode(code);
      if (code && !passed[code] && needed.indexOf(code) === -1) needed.push(code);
    });

    var missing = [];
    var byCode = {};
    var candidates = [];

    (input.modules || []).forEach(function (raw) {
      var mod = normalizeModule(raw, sem);
      if (!mod.code || !mod.credits) return;
      if (passed[mod.code] || byCode[mod.code]) return;
      byCode[mod.code] = mod;
      if (needed.indexOf(mod.code) !== -1) mod.needed = true;
      if (mod.reason) return; // full / not running / no timetable: never planned
      candidates.push(mod);
    });

    // A needed module that cannot be taken is what makes a full plan impossible.
    needed.forEach(function (code) {
      var mod = byCode[code];
      if (!mod) {
        missing.push({ code: code, reason: "is not in the CSNL module list" });
        return;
      }
      if (mod.reason) missing.push({ code: code, reason: mod.reason });
      else mod.needed = true;
    });

    var availableCredits = candidates.reduce(function (sum, m) {
      return sum + m.credits;
    }, 0);

    var required = candidates.filter(function (m) {
      return m.needed;
    });
    var optional = candidates
      .filter(function (m) {
        return !m.needed;
      })
      .sort(function (a, b) {
        return b.credits - a.credits || a.code.localeCompare(b.code);
      });

    var baseCredits = required.reduce(function (sum, m) { return sum + m.credits; }, 0);

    var baseClashes = 0;
    for (var i = 0; i < required.length; i++) {
      for (var j = i + 1; j < required.length; j++) {
        if (!modulesCompatible(required[i], required[j])) baseClashes++;
      }
    }

    // Pairwise compatibility is asked thousands of times during the search,
    // so each pair is checked once and remembered.
    var compatMemo = {};
    function pairClashes(a, b) {
      var key = a.code < b.code ? a.code + "|" + b.code : b.code + "|" + a.code;
      var v = compatMemo[key];
      if (v === undefined) {
        v = modulesCompatible(a, b) ? 0 : 1;
        compatMemo[key] = v;
      }
      return v;
    }

    function addedClashes(mod, chosen) {
      var n = 0;
      for (var i = 0; i < chosen.length; i++) {
        if (pairClashes(mod, chosen[i])) n++;
      }
      return n;
    }

    function rulesOk(chosen) {
      return rulesViolation(chosen, passedTotals) === null;
    }

    var best = null;
    var ties = [];
    var nodes = 0;
    var timedOut = false;

    function consider(mods, clashes, complete) {
      // Pairwise compatibility can miss a set with no single clash-free pick.
      // Count such a set as one clash so a genuinely clash-free plan wins.
      if (clashes === 0 && mods.length > 1 && !sessionsAssignable(mods)) clashes = 1;
      var stats = statsOf(mods, clashes, complete);
      if (!rulesOk(mods)) return;
      var score = { clashes: stats.clashes, minutes: stats.minutes };
      if (!best || score.clashes < best.stats.clashes ||
          (score.clashes === best.stats.clashes && score.minutes < best.stats.minutes)) {
        best = { stats: stats, key: codeKey(mods) };
        ties = [];
        return;
      }
      if (score.clashes === best.stats.clashes && score.minutes === best.stats.minutes) {
        var key = codeKey(mods);
        if (key !== best.key && !ties.some(function (t) { return t.key === key; })) {
          ties.push({ stats: stats, key: key });
        }
      }
    }

    // Exact search at a fixed clash budget. Each clash budget is tried in
    // turn, so the first plan found wins the "fewest clashes" criterion.
    function searchExact(maxClashes) {
      var suffix = new Array(optional.length + 1).fill(0);
      for (var s = optional.length - 1; s >= 0; s--) {
        suffix[s] = suffix[s + 1] + optional[s].credits;
      }
      var chosen = required.slice();
      var baseMinutes = required.reduce(function (sum, m) { return sum + m.minutes; }, 0);

      // Cheapest minutes that can cover each remaining credit total, ignoring
      // clashes and rules (a 0/1 knapsack). Any real completion needs at least
      // this much class time, so a branch that already exceeds the best plan
      // can be dropped without losing the optimum.
      var lb = new Array(target + 1).fill(Infinity);
      lb[0] = 0;
      for (var q = 0; q < optional.length; q++) {
        var cm = optional[q];
        for (var c = target; c >= cm.credits; c--) {
          if (lb[c - cm.credits] + cm.minutes < lb[c]) lb[c] = lb[c - cm.credits] + cm.minutes;
        }
      }

      if (baseClashes > maxClashes) return;
      if (baseCredits > target) return;
      if (!rulesOk(chosen)) return;

      function walk(startIdx, credits, mins, clashes) {
        if (timedOut) return;
        if (++nodes > NODE_BUDGET || (nodes % 1024 === 0 && Date.now() - started > TIME_BUDGET_MS)) {
          timedOut = true;
          return;
        }
        if (clashes > maxClashes) return;
        if (credits === target) {
          consider(chosen.slice(), clashes, true);
          return;
        }
        if (startIdx >= optional.length) return;
        if (credits + suffix[startIdx] < target) return;
        if (best && clashes === best.stats.clashes) {
          if (mins >= best.stats.minutes) return;
          var floorLeft = lb[target - credits];
          if (!isFinite(floorLeft)) return; // this need cannot be covered exactly
          // One equal plan is enough to offer the choice, so once it is in
          // hand, equal-hours branches are dropped and only better ones run.
          if (ties.length ? mins + floorLeft >= best.stats.minutes : mins + floorLeft > best.stats.minutes) return;
        }

        for (var i = startIdx; i < optional.length; i++) {
          var mod = optional[i];
          if (credits + mod.credits > target) continue;
          if (credits + mod.credits + suffix[i + 1] < target) break;
          var extra = addedClashes(mod, chosen);
          if (clashes + extra > maxClashes) continue;
          if (!rulesOk(chosen.concat([mod]))) continue;
          chosen.push(mod);
          walk(i + 1, credits + mod.credits, mins + mod.minutes, clashes + extra);
          chosen.pop();
          if (timedOut) return;
        }
      }

      walk(0, baseCredits, baseMinutes, baseClashes);
    }

    for (var k = 0; k <= MAX_CLASHES && !(best && best.stats.clashes <= k) && !timedOut; k++) {
      searchExact(k);
    }

    // No exact plan: build the closest one, adding modules while they fit and
    // keep the rules. It is shown as incomplete, never as a working plan.
    function closest() {
      var chosen = required.slice();
      var credits = baseCredits;
      var clashes = baseClashes;
      var pool = optional.slice().sort(function (a, b) {
        var ca = addedClashes(a, chosen);
        var cb = addedClashes(b, chosen);
        return ca - cb || b.credits - a.credits || a.minutes - b.minutes ||
          a.code.localeCompare(b.code);
      });
      for (var i = 0; i < pool.length; i++) {
        var mod = pool[i];
        if (credits + mod.credits > target) continue;
        if (!rulesOk(chosen.concat([mod]))) continue;
        chosen.push(mod);
        credits += mod.credits;
        clashes += addedClashes(mod, chosen.slice(0, -1));
      }
      return statsOf(chosen, clashes, false);
    }

    var planStats = best ? best.stats : closest();
    var alternateStats = best && ties.length ? ties[0].stats : null;

    // Verify the plan can really be timetabled. Two modules can be pairwise
    // compatible yet have no single clash-free pick; that counts as a clash.
    var assignmentOk = planStats.modules.length ? assignmentExists(planStats.modules) : true;
    // Pairwise clash counts can miss a set with no single clash-free pick.
    if (!assignmentOk && planStats.clashes === 0) planStats.clashes = 1;

    var requiredCodes = required.map(function (m) { return m.code; });
    var complete = missing.length === 0 && planStats.credits === target && planStats.clashes === 0;

    var blockingRule = null;
    if (!complete) {
      if (missing.length) {
        blockingRule = missing[0].code + " " + missing[0].reason + ", so the plan cannot be complete.";
      } else if (availableCredits < target) {
        blockingRule = "There are only " + availableCredits + " credits of modules available, so " +
          target + " cannot be reached.";
      } else {
        // Which rule kept the plan short? Measure the same fill with the
        // rules switched off.
        var free = required.slice();
        var freeCredits = baseCredits;
        for (var f = 0; f < optional.length; f++) {
          if (freeCredits + optional[f].credits <= target) {
            free.push(optional[f]);
            freeCredits += optional[f].credits;
          }
        }
        var broken = rulesViolation(free, passedTotals);
        if (freeCredits === target && broken) {
          blockingRule = broken === "Level 3"
            ? "The CSNL Level 3 limit (20 credits) leaves no way to reach " + target + " credits."
            : "The CSNL non-COMP limit (15 credits) leaves no way to reach " + target + " credits.";
        } else if (!assignmentOk || (best && best.stats.clashes > 0)) {
          blockingRule = "Every combination I could build has at least one timetable clash.";
        } else {
          blockingRule = "No combination reaches " + target + " credits with these modules.";
        }
      }
    }

    // Reasons, one short line each, for the modules in every plan shown.
    function assignReasons(mods) {
      var minMinutesByCredit = {};
      mods.forEach(function (m) {
        var key = String(m.credits);
        if (minMinutesByCredit[key] == null || m.minutes < minMinutesByCredit[key]) {
          minMinutesByCredit[key] = m.minutes;
        }
      });
      mods.forEach(function (m) {
        if (m.needed) m.reason = "You ticked it.";
        else if (m.core) m.reason = "Core module on the CSNL list.";
        else if (m.minutes === minMinutesByCredit[String(m.credits)]) {
          m.reason = "No clash, and a light " + m.credits + "-credit choice.";
        } else m.reason = "No clash; fills " + m.credits + " credits.";
      });
    }
    assignReasons(planStats.modules);
    if (alternateStats) assignReasons(alternateStats.modules);

    return {
      version: DATA_VERSION,
      programme: input.programme || "CSNL",
      semester: sem,
      target: target,
      needed: needed,
      required: requiredCodes,
      availableCredits: availableCredits,
      ok: planStats.modules.length > 0 || target === 0,
      complete: !!complete,
      plan: planStats,
      alternate: alternateStats,
      tie: !!(alternateStats && best),
      missing: missing,
      blockingRule: blockingRule,
      timedOut: timedOut,
      ms: Date.now() - started,
    };
  }

  return {
    findBestPlan: findBestPlan,
    TAUGHT_TARGET: TAUGHT_TARGET,
    MAX_LEVEL3: MAX_LEVEL3,
    MAX_NON_COMP: MAX_NON_COMP,
    _classesClash: classesClash,
    _contactMinutes: contactMinutes,
    _levelOf: levelOf,
  };
});
