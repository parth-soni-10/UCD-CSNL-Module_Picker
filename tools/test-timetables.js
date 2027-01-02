// Test harness for the live UCD timetable data.
//
//   node tools/test-timetables.js [--fresh]
//
// Fetches the catalogue + every module's live timetable through the local
// server (http://localhost:8787), then runs the same logic the frontend uses
// (offeringKey / normalizeTimetable / classesClash / clashFreeAssignment /
// findPlans) against every combination of modules:
//
//   1. Data-quality checks (target year, clean term codes, no garbage types)
//   2. Every module pair — can both be taken together, and which pairs can
//      never coexist?
//   3. Internal clashes within a single module's own classes
//   4. The clash-free plan builder (findPlans) for several targets and
//      semesters — every returned plan must be genuinely clash-free
//
// Start the server first:  node server.js

"use strict";

const BASE = "http://localhost:8787";

// The parser and the year rule come from the page's own core, so this harness
// reads the module list exactly as the picker does.
const CSNLCore = require("../csnl-core.js");
const {
  retryDelayMs,
  isRetryableMessage,
  isHandlerTimeoutMessage,
  assessmentMapReady,
  assessmentMapState,
  classifyErrors,
  upstreamSummary,
} = require("./harness-upstream.js");

// --- app.js logic -----------------------------------------------------------
//
// The pure timetable rules (offering key, normalization, time/term parsing,
// exam rows and alternative groups) come from csnl-core.js. The clash/plan
// evaluators below stay local to the harness because they encode the harness's
// own pair and solver checks.

const {
  offeringKey,
  normalizeTimetable,
  timeToMinutes,
  classTerms,
  isExamSitting,
  moduleHasExam,
  isAlternativeGroup,
  moduleLevel,
} = CSNLCore;

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
// Plan-builder preference filters (mirrors app.js planPrefs) - exercised by
// section [6c]. Empty selection = "max per day" counts module classes only.
const prefs = CSNLCore.defaultPlanPrefs();
const currentSelection = () => [];

function classesClash(a, b) {
  if (!a || !b || a.day !== b.day) return false;
  // Classes in disjoint trimesters can never run at the same time (Autumn
  // weeks 1-12 vs Spring weeks 20-33 share no week), so they never clash.
  const ta = classTerms(a);
  const tb = classTerms(b);
  if (ta.length && tb.length && !ta.some((t) => tb.includes(t))) return false;
  const s1 = timeToMinutes(a.startTime);
  const e1 = timeToMinutes(a.endTime);
  const s2 = timeToMinutes(b.startTime);
  const e2 = timeToMinutes(b.endTime);
  if (Math.max(s1, s2) >= Math.min(e1, e2)) return false;
  const wa = a.weeks && a.weeks.length ? a.weeks : null;
  const wb = b.weeks && b.weeks.length ? b.weeks : null;
  if (wa && wb) return wa.some((w) => wb.includes(w));
  return true;
}

// A final sitting is not a teaching session. UCD labels a sitting with the
// week number the module's own timetable uses, so two modules can sit a final
// in the same slot with labels that never meet: COMP40370's is "week 6, week
// 11" and COMP47970's is "week 33", both at Wed 13:00. Comparing those labels
// the way classesClash compares teaching weeks can never match, so a pair whose
// finals collide passed every check here. Sittings are compared as sittings
// instead: same day, overlapping times, same trimester.
function examSittingClash(a, b) {
  if (!isExamSitting(a) || !isExamSitting(b)) return false;
  if (a.day !== b.day) return false;
  const ta = classTerms(a);
  const tb = classTerms(b);
  if (ta.length && tb.length && !ta.some((t) => tb.includes(t))) return false;
  return (
    Math.max(timeToMinutes(a.startTime), timeToMinutes(b.startTime)) <
    Math.min(timeToMinutes(a.endTime), timeToMinutes(b.endTime))
  );
}

// Two rows of the same course that share day/time/type but differ only by
// offering group are mutually-exclusive alternative groups (one session, e.g.
// two parallel practical groups in different rooms), not a conflict — the app
// never red-flags them, so internal-clash checks must apply the same rule.
// code -> true when the module page lists an end-of-trimester exam (loaded
// from the assessments function in main(); mirrors examMap in app.js).
const assessmentExamMap = new Map();
function isExamModule(code, data) {
  if (assessmentExamMap.get(code)) return true;
  return moduleHasExam(data);
}

// Can these two modules be taken together? There must be a class in each
// whose schedules don't overlap, and no two final sittings at the same time -
// a pair whose finals collide can never be sat together, however free the
// teaching weeks look.
function modulesCompatible(a, b) {
  if (a.data.classes.some((ca) => b.data.classes.some((cb) => examSittingClash(ca, cb)))) return false;
  for (const ca of a.data.classes) {
    for (const cb of b.data.classes) {
      if (!classesClash(ca, cb)) return true;
    }
  }
  return false;
}

// Picks one class per module so that no two clash, or null if impossible.
function clashFreeAssignment(mods) {
  const groups = mods.map((m) => m.data.classes);
  const chosen = [];
  function tryAssign(i) {
    if (i === groups.length) return true;
    for (const cls of groups[i]) {
      if (!chosen.some((c) => classesClash(c, cls) || examSittingClash(c, cls))) {
        chosen.push(cls);
        if (tryAssign(i + 1)) return true;
        chosen.pop();
      }
    }
    return false;
  }
  return tryAssign(0) ? chosen : null;
}

// --- fetch helpers ---------------------------------------------------------

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

const TIMETABLE_RETRIES = 2; // the first pass plus 2 retries for transient UCD errors

async function fetchTimetableBatch(codes, q) {
  const results = {};
  const errors = {};
  for (let i = 0; i < codes.length; i += 20) {
    const batch = codes.slice(i, i + 20);
    const json = await getJson(
      `${BASE}/.netlify/functions/timetable?codes=${encodeURIComponent(batch.join(","))}${q}`
    );
    Object.assign(results, json.results || {});
    Object.assign(errors, json.errors || {});
  }
  return { results, errors };
}

// The timetable endpoint reports a per-module error when UCD Hub fails. Retry
// only retryable (5xx, 429, timeout, dropped connection) errors with backoff,
// a small number of times, before giving up. A success removes the error.
async function fetchTimetables(codes, q) {
  const results = {};
  const errors = {};
  let pending = codes;
  for (let attempt = 0; attempt <= TIMETABLE_RETRIES; attempt++) {
    if (!pending.length) break;
    if (attempt > 0) {
      const classified = classifyErrors(errors);
      const wait = retryDelayMs(attempt - 1);
      const parts = Object.entries(classified.statusCounts).map(
        ([label, count]) => `${label}: ${count}`
      );
      if (classified.incomplete.length) parts.push(`cold-budget timeout: ${classified.incomplete.length}`);
      console.log(
        `  Retry ${attempt}/${TIMETABLE_RETRIES}: ${pending.length} timetable fetch error(s) (${parts.join(", ")}) after ${wait}ms`
      );
      await new Promise((r) => setTimeout(r, wait));
    }
    const batch = await fetchTimetableBatch(pending, q);
    Object.assign(results, batch.results);
    for (const [code, message] of Object.entries(batch.errors)) errors[code] = message;
    for (const code of Object.keys(batch.results)) delete errors[code];
    if (attempt === TIMETABLE_RETRIES) break;
    pending = Object.keys(errors).filter(
      (code) => isRetryableMessage(errors[code]) || isHandlerTimeoutMessage(errors[code])
    );
  }
  return { results, errors };
}

// --- checks ----------------------------------------------------------------

function qualityChecks(results, targetYear) {
  const problems = [];
  for (const [code, d] of Object.entries(results)) {
    if (d.found === false) continue;
    if (Array.isArray(d.classes) && d.classes.length) {
      if (d.year !== targetYear) {
        problems.push(`${code}: served year ${d.year}, expected ${targetYear}`);
      }
      for (const cls of d.classes) {
        if (cls.termCode && /\s/.test(String(cls.termCode))) {
          problems.push(`${code}: multi-value termCode ${JSON.stringify(cls.termCode)}`);
        }
        if (cls.crn && /\s/.test(String(cls.crn))) {
          problems.push(`${code}: multi-value crn ${JSON.stringify(cls.crn)}`);
        }
        if (!DAYS.includes(cls.day)) {
          problems.push(`${code}: unknown day ${JSON.stringify(cls.day)}`);
        }
        if (!/^\d{1,2}:\d{2}$/.test(String(cls.startTime)) || !/^\d{1,2}:\d{2}$/.test(String(cls.endTime))) {
          problems.push(`${code}: bad time ${cls.startTime}-${cls.endTime}`);
        }
        if (cls.lengthMins <= 0) {
          problems.push(`${code}: non-positive length ${cls.lengthMins}`);
        }
      }
    }
  }
  return problems;
}

async function main() {
  const fresh = process.argv.includes("--fresh");
  const q = fresh ? "&fresh=1" : "";

  console.log("Fetching catalogue…");
  const cat = await getJson(`${BASE}/.netlify/functions/catalogue`);
  const themes = CSNLCore.parseCatalogue(cat);
  const all = [];
  for (const t of themes) {
    for (const c of t.courses) {
      const code = c.key;
      if (!all.some((x) => x.code === code)) {
        all.push({ code, title: c.title, credits: c.credits, semester: c.semester, kind: c.kind });
      }
    }
  }
  const codes = all.map((m) => m.code);
  console.log(`Catalogue: ${codes.length} modules, target year ${cat.year || "?"}`);

  // Exam map from the module pages (assessments function) — same source the
  // app's no-exam plan builder uses.
  try {
    const assess = await getJson(`${BASE}/.netlify/functions/assessments`);
    for (const [code, r] of Object.entries(assess.results || {})) {
      if (r && r.status === "ok" && r.hasFinalExam) assessmentExamMap.set(code, true);
    }
    if (assessmentMapReady(assess)) {
      console.log(
        `Assessments: ${Object.keys(assess.results || {}).length} pages read, ${assessmentExamMap.size} with a final exam${assess.stale ? " (STALE)" : ""}`
      );
    } else {
      console.log(
        `Assessments: ${assessmentMapState(assess)} — the served map is not ready yet; section [7] will report this as a cold-start timing failure, not data drift`
      );
    }
  } catch (e) {
    console.log(`Assessments: unavailable (${e.message}) — falling back to EXAM/EXM rows only`);
  }

  const fetched = await fetchTimetables(codes, q);
  const results = fetched.results;
  const errors = fetched.errors;
  const bad = Object.keys(errors);
  let upstreamErrorCount = 0;
  let fetchFails = 0;
  let incompleteErrorCount = 0;
  if (bad.length) {
    const classified = classifyErrors(errors);
    if (classified.upstream.length) {
      upstreamErrorCount += classified.upstream.length;
      console.log(`  UPSTREAM FAILURE — ${upstreamSummary(classified)}`);
      console.log(`    affected: ${classified.upstream.map((x) => x.code).sort().join(", ")}`);
    }
    if (classified.incomplete.length) {
      incompleteErrorCount += classified.incomplete.length;
      console.log(
        `  INCOMPLETE RESPONSE — ${classified.incomplete.length} timetable module(s) hit the local server's cold-response budget before UCD finished ("Timed out waiting for UCD"); the endpoint returned a snapshot, not a UCD data error or app defect.`
      );
      console.log(`    affected: ${classified.incomplete.map((x) => x.code).sort().join(", ")}`);
    }
    if (classified.other.length) {
      fetchFails += classified.other.length;
      console.log(`  FAIL — ${classified.other.length} timetable module(s) failed with a non-transient error: ${classified.other.map((x) => x.code).sort().join(", ")}`);
    }
    const reasons = new Map();
    for (const code of bad) {
      const r = String(errors[code] || "unknown");
      if (!reasons.has(r)) reasons.set(r, []);
      reasons.get(r).push(code);
    }
    for (const [reason, list] of reasons) {
      console.log(`    ${list.length}× ${reason} (e.g. ${list.slice(0, 3).join(", ")})`);
    }
  }

  const live = new Map();
  for (const code of codes) {
    const d = results[code];
    if (d) live.set(code, normalizeTimetable(d));
    else live.set(code, { found: false, reason: "missing" });
  }

  // ---- 1. data quality
  const targetYear = CSNLCore.yearLabel(cat.year);
  const problems = qualityChecks(results, targetYear);
  console.log(`\n[1] Data quality (target year ${targetYear}):`);
  if (problems.length) {
    console.log(`  FAIL — ${problems.length} problem(s):`);
    for (const p of problems.slice(0, 40)) console.log(`    - ${p}`);
  } else {
    console.log("  OK — all served timetables are for the target year with clean term codes/CRNs");
  }

  // ---- 2. pairwise combination test
  console.log("\n[2] Every module pair (every subject × every subject):");
  const withClasses = all.filter((m) => live.get(m.code) && live.get(m.code).classes && live.get(m.code).classes.length);
  const byCode = new Map(withClasses.map((m) => [m.code, { ...m, data: live.get(m.code) }]));
  let pairs = 0;
  const impossible = [];
  for (let i = 0; i < withClasses.length; i++) {
    for (let j = i + 1; j < withClasses.length; j++) {
      pairs++;
      const a = byCode.get(withClasses[i].code);
      const b = byCode.get(withClasses[j].code);
      if (!modulesCompatible(a, b)) {
        impossible.push(`${a.code} (${a.title}) × ${b.code} (${b.title})`);
      }
    }
  }
  console.log(`  ${pairs} pairs checked — ${impossible.length} can never be taken together (no clash-free assignment exists).`);
  for (const p of impossible) console.log(`    - ${p}`);
  if (!impossible.length) console.log("  OK — every pair of modules can coexist in some offering combination.");

  // ---- 3. internal clashes within a module's own classes
  // Same-course rows that share day/time/type are alternative groups (one
  // session, pick one group) and are never a conflict — match the app.
  console.log("\n[3] Internal clashes (a module's own classes overlapping, excluding alternative groups):");
  let internal = 0;
  for (const m of withClasses) {
    const cls = live.get(m.code).classes;
    for (let i = 0; i < cls.length; i++) {
      for (let j = i + 1; j < cls.length; j++) {
        if (classesClash(cls[i], cls[j]) && !isAlternativeGroup(cls[i], cls[j])) {
          internal++;
          console.log(`  - ${m.code}: ${cls[i].type} ${cls[i].day} ${cls[i].startTime} × ${cls[j].type} ${cls[j].day} ${cls[j].startTime}`);
        }
      }
    }
  }
  if (!internal) console.log("  OK — no module has a genuine internal conflict (excluding alternative groups).");

  // ---- 3b. exam-sitting clashes between two modules
  // A final is sat once, so two modules whose finals share a slot can never be
  // taken together - but their week labels are per module and never meet, so
  // [2] and [3] cannot see it. This is the check that closes that gap.
  console.log("\n[3b] Exam-sitting clashes (two modules whose finals are at the same time):");
  let sittingClashes = 0;
  let sittingFails = 0;
  for (let i = 0; i < withClasses.length; i++) {
    for (let j = i + 1; j < withClasses.length; j++) {
      const A = byCode.get(withClasses[i].code);
      const B = byCode.get(withClasses[j].code);
      for (const ca of A.data.classes) {
        for (const cb of B.data.classes) {
          if (!examSittingClash(ca, cb)) continue;
          sittingClashes++;
          console.log(
            `  - ${A.code} ${ca.type} ${ca.day} ${ca.startTime} (S${classTerms(ca).join("+")}) × ${B.code} ${cb.type} ${cb.day} ${cb.startTime} (S${classTerms(cb).join("+")})`
          );
        }
      }
    }
  }
  if (!sittingClashes)
    console.log("  OK — no two modules sit a final in the same slot (same trimester, same day and time).");
  // The rule must fire on a real collision even when UCD labels the two
  // sittings with different week numbers - that is the gap this closes, and no
  // pair on today's data exercises it.
  {
    const a = { type: "EXAM", day: "Fri", startTime: "11:00", endTime: "12:50", weeks: [6], term: "1" };
    const b = { type: "EXAM", day: "Fri", startTime: "11:00", endTime: "12:50", weeks: [7], term: "1" };
    const spring = { type: "EXAM", day: "Fri", startTime: "11:00", endTime: "12:50", weeks: [30], term: "2" };
    const teaching = { type: "TUT", day: "Fri", startTime: "11:00", endTime: "12:50", weeks: [7], term: "1" };
    const flag = (m, c, x) => modulesCompatible({ code: "AAA", data: { classes: [m] } }, { code: "BBB", data: { classes: [x] } }) === c;
    const ok =
      !classesClash(a, b) &&
      examSittingClash(a, b) &&
      !examSittingClash(a, spring) &&
      flag(a, false, b) &&
      flag(a, true, spring) &&
      !examSittingClash(a, teaching);
    if (!ok) sittingFails++;
    console.log(
      ok
        ? "  OK — self-check: two sittings at the same slot clash even with different week labels, a Spring sitting does not, and the pair is refused."
        : "  FAIL — self-check: the exam-sitting rule did not behave as intended"
    );
  }

  // ---- 4. plan builder
  console.log("\n[4] Clash-free plan builder:");
  const POLICY_MAX_LEVEL3 = CSNLCore.LIMITS.maxLevel3;
  const POLICY_MAX_NON_COMP = CSNLCore.LIMITS.maxNonComp;
  function planViolatesPolicy(modules) {
    let l3 = 0;
    let nonComp = 0;
    for (const m of modules) {
      if (moduleLevel(m.code) <= 3) l3 += m.credits;
      if (!String(m.code).startsWith("COMP")) nonComp += m.credits;
    }
    return l3 > POLICY_MAX_LEVEL3 || nonComp > POLICY_MAX_NON_COMP;
  }
  function planPool(sem, noExam) {
    const pool = [];
    for (const m of all) {
      const data = live.get(m.code);
      if (!data || !data.found || !data.classes || !data.classes.length) continue;
      if (noExam && isExamModule(m.code, data)) continue;
      const credits = m.credits || 0;
      if (!credits) continue;
      const sems = String(m.semester || (data && data.semester) || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (sem !== "all" && sems.length && !sems.includes(sem)) continue;
      // Preference filters mirror app.js planPool: drop modules that cannot
      // satisfy "no 9am" / "no Friday" / "max modules per day".
      if (prefs.noEarly && data.classes.some((cls) => timeToMinutes(cls.startTime) < 10 * 60)) continue;
      if (prefs.noFriday && data.classes.every((cls) => cls.day === "Fri")) continue;
      if (prefs.maxPerDay > 0) {
        const perDay = {};
        for (const cls of data.classes) perDay[cls.day] = (perDay[cls.day] || 0) + 1;
        let possible = true;
        for (const day of Object.keys(perDay)) {
          const selectedOnDay = currentSelection().filter((s) => {
            if (s.code === m.code) return false;
            const d = live.get(s.code);
            const other = d && d.classes ? d.classes.find((x) => offeringKey(x) === s.offeringKey) : null;
            return other && other.day === day;
          }).length;
          if (perDay[day] + selectedOnDay > prefs.maxPerDay) possible = false;
        }
        if (!possible) continue;
      }
      pool.push({ code: m.code, credits, semester: m.semester || (data && data.semester) || "", info: { title: m.title, credits }, data });
    }
    return pool;
  }
  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
  function findPlans(target, sem, maxCombos, noExam, limit, skip) {
    limit = limit || 6;
    const known = skip instanceof Set ? skip : new Set();
    const pool = planPool(sem, noExam);
    if (pool.length < 2) return [];
    const tolerance = 5;
    const found = new Map();
    const cfaMemo = new Map();
    const n = pool.length;
    const compatMat = Array.from({ length: n }, () => new Array(n).fill(false));
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) compatMat[i][j] = compatMat[j][i] = modulesCompatible(pool[i], pool[j]);
    function addPlan(mods) {
      if (mods.length < 2) return;
      const total = mods.reduce((s, m) => s + m.credits, 0);
      if (Math.abs(total - target) > tolerance) return;
      if (planViolatesPolicy(mods)) return;
      // A "Both semesters" plan must actually span both (mirrors app.js).
      if (sem === "all") {
        const hasS1 = mods.some((m) => String(m.semester || "").includes("1"));
        const hasS2 = mods.some((m) => String(m.semester || "").includes("2"));
        if (!hasS1 || !hasS2) return;
      }
      const key = mods.map((m) => m.code).sort().join(",");
      if (found.has(key) || known.has(key)) return;
      if (!cfaMemo.has(key)) cfaMemo.set(key, !!clashFreeAssignment(mods));
      if (!cfaMemo.get(key)) return;
      found.set(key, { modules: mods.slice(), total, diff: Math.abs(total - target) });
    }
    for (let r = 0; r < 6; r++) {
      if (found.size >= limit) break;
      const order = r === 0 ? [...pool].sort((a, b) => b.credits - a.credits) : shuffle([...pool]);
      if (target <= 45) {
        const suffixMax = new Array(order.length + 1).fill(0);
        for (let i = order.length - 1; i >= 0; i--) suffixMax[i] = suffixMax[i + 1] + order[i].credits;
        const combo = [];
        let explored = 0;
        function search(startIdx, total) {
          if (found.size >= limit) return;
          if (explored >= maxCombos) return;
          explored++;
          if (combo.length >= 2 && Math.abs(total - target) <= tolerance) addPlan(combo);
          for (let i = startIdx; i < order.length; i++) {
            const m = order[i];
            if (total + m.credits > target + tolerance) continue;
            if (total + suffixMax[i] < target - tolerance) break;
            let ok = true;
            for (const cm of combo) if (!compatMat[pool.indexOf(cm)][pool.indexOf(m)]) { ok = false; break; }
            if (!ok) continue;
            combo.push(m);
            search(i + 1, total + m.credits);
            combo.pop();
          }
        }
        search(0, 0);
      }
      for (let a = 0; a < Math.ceil(900 / 6); a++) {
        if (found.size >= limit) break;
        const ord = shuffle([...pool]);
        const cap = target + tolerance - Math.floor(Math.random() * (tolerance + 1));
        const g = [];
        let gt = 0;
        for (const m of ord) {
          if (gt + m.credits > cap) continue;
          let ok = true;
          for (const cm of g) if (!compatMat[pool.indexOf(cm)][pool.indexOf(m)]) { ok = false; break; }
          if (!ok) continue;
          g.push(m);
          gt += m.credits;
        }
        addPlan(g);
      }
    }
    // Mirror of app.js: order by credit fit, then days on campus, then
    // sessions, then module count (planWorkload's ranking).
    const wlScore = (modules) => {
      const days = new Set();
      let sessions = 0;
      for (const m of modules)
        for (const cls of m.data.classes) {
          if (DAYS.includes(cls.day)) days.add(cls.day);
          sessions++;
        }
      return days.size * 1000 + sessions;
    };
    const results = [...found.values()]
      .map((p) => ({ ...p, wl: wlScore(p.modules) }))
      .sort((a, b) => a.diff - b.diff || a.wl - b.wl || a.modules.length - b.modules.length);
    return results.slice(0, limit);
  }

  let planFails = 0;
  for (const target of [30, 60, 90]) {
    for (const sem of ["1", "2", "all"]) {
      const t0 = Date.now();
      const plans = findPlans(target, sem, 4000, false, 6);
      const elapsed = Date.now() - t0;
      const label = `${target}cr sem=${sem}`;
      if (!plans.length) {
        console.log(`  ${label}: no plans found (${elapsed}ms) — not a failure, but flag if plans are expected`);
        continue;
      }
      // verify every plan is genuinely clash-free AND policy-clean (and, for
      // the "all" target, that it actually spans both semesters)
      let ok = true;
      for (const plan of plans) {
        const mods = plan.modules.map((m) => ({ code: m.code, data: m.data }));
        if (!clashFreeAssignment(mods)) { ok = false; planFails++; }
        if (planViolatesPolicy(plan.modules)) { ok = false; planFails++; }
        if (sem === "all") {
          const sems = plan.modules.map((m) => String(m.semester || ""));
          if (!sems.some((s) => s.includes("1")) || !sems.some((s) => s.includes("2"))) {
            ok = false;
            planFails++;
          }
        }
      }
      console.log(`  ${label}: ${plans.length} plan(s) in ${elapsed}ms — ${ok ? "OK, all genuinely clash-free and policy-clean" : "FAIL (contains a clashing or policy-violating plan)"}`);
      for (const p of plans.slice(0, 2)) {
        console.log(`      ${p.total}cr ${p.modules.map((m) => m.code).join(" + ")}`);
      }
    }
  }
  if (planFails) console.log(`  FAIL — ${planFails} plan(s) were not clash-free`);
  else console.log("  OK — every suggested plan is genuinely clash-free and within CSNL credit rules.");

  // ---- 4b. no-exam plan builder
  console.log("\n[4b] No-exam plan builder (final-exam modules excluded):");
  const examMods = all.filter((m) => isExamModule(m.code, live.get(m.code))).map((m) => m.code);
  console.log(`  modules with a final exam: ${examMods.length ? examMods.join(", ") : "(none)"}`);
  let noExamFails = 0;
  let noExamPlansTotal = 0;
  for (const target of [30, 60]) {
    for (const sem of ["1", "2", "all"]) {
      const plans = findPlans(target, sem, 4000, true);
      noExamPlansTotal += plans.length;
      for (const plan of plans) {
        const mods = plan.modules.map((m) => ({ code: m.code, data: m.data }));
        if (!clashFreeAssignment(mods)) { noExamFails++; continue; }
        for (const m of plan.modules) {
          if (isExamModule(m.code, m.data)) {
            noExamFails++;
            console.log(`  FAIL — no-exam plan ${target}cr sem=${sem} includes exam module ${m.code}`);
          }
        }
      }
      console.log(`  ${target}cr sem=${sem}: ${plans.length} exam-free plan(s) — ${plans.length ? "OK" : "(none found)"}`);
      for (const p of plans.slice(0, 1)) {
        console.log(`      ${p.total}cr ${p.modules.map((m) => m.code).join(" + ")}`);
      }
    }
  }
  // every exam module must be genuinely excluded from every no-exam pool
  for (const sem of ["1", "2", "all"]) {
    const excluded = planPool(sem, true).map((m) => m.code);
    for (const code of examMods) {
      if (excluded.includes(code)) { noExamFails++; console.log(`  FAIL — exam module ${code} still in no-exam pool (sem=${sem})`); }
    }
  }
  // GEOG40820 is the user-reported regression: its final exam exists only on
  // the module page (no EXAM/EXM timetable row), so the assessment scrape
  // must be what catches it.
  if (live.get("GEOG40820") && live.get("GEOG40820").classes && live.get("GEOG40820").classes.length) {
    if (!isExamModule("GEOG40820", live.get("GEOG40820"))) {
      noExamFails++;
      console.log("  FAIL — GEOG40820 has a module-page final exam but is not marked as an exam module");
    } else {
      console.log("  OK — GEOG40820 correctly excluded via its module-page assessment (regression case)");
    }
  }
  // COMP41740 is the second user-reported regression: its page lists a 60%
  // "Exam (In-person)" whose description says "final exam" although it's
  // timed "Week 12" — the wording rule must catch it. COMP40725 (week-9
  // mid-term) and MIS30010 (week-8 in-class test) must stay exam-free.
  for (const [code, want] of [["COMP41740", true], ["COMP40725", false], ["MIS30010", false], ["COMP31010", false], ["COMP40610", false], ["EEEN40680", false]]) {
    if (!live.get(code) || !assessmentExamMap.size) continue; // module or assessments unavailable
    if (!!assessmentExamMap.get(code) !== want) {
      noExamFails++;
      console.log(`  FAIL — ${code} exam verdict is ${!!assessmentExamMap.get(code)}, expected ${want}`);
    } else {
      console.log(`  OK — ${code} exam verdict ${want ? "true" : "false"} (regression case)`);
    }
  }
  if (noExamFails) console.log(`  FAIL — ${noExamFails} no-exam plan problem(s)`);
  else if (noExamPlansTotal) console.log("  OK — every no-exam plan excludes all final-exam modules and is genuinely clash-free.");
  else console.log("  WARN — no exam-free plans found for any target/semester (pool may be too small)");

  // ---- 5. cross-semester separation
  console.log("\n[5] Cross-semester separation (same slot, different semesters):");
  const allClasses = [];
  for (const m of withClasses) {
    for (const cl of live.get(m.code).classes) allClasses.push({ code: m.code, cls: cl });
  }
  let crossSem = 0;
  for (let i = 0; i < allClasses.length; i++) {
    for (let j = i + 1; j < allClasses.length; j++) {
      const A = allClasses[i];
      const B = allClasses[j];
      if (A.code === B.code) continue; // a module's own classes are covered in [3]
      const ta = classTerms(A.cls);
      const tb = classTerms(B.cls);
      if (!ta.length || !tb.length) continue;
      if (!ta.some((t) => tb.includes(t)) && classesClash(A.cls, B.cls)) {
        crossSem++;
        console.log(`  - ${A.code} ${A.cls.type} ${A.cls.day} ${A.cls.startTime} (S${ta.join("+")}) × ${B.code} ${B.cls.type} ${B.cls.day} ${B.cls.startTime} (S${tb.join("+")})`);
      }
    }
  }
  if (!crossSem) console.log("  OK — classes in different semesters are never reported as clashing.");

  // 5b. Same check with the proxy's term field stripped: browsers that cached
  // timings before the term field existed must behave identically, because
  // classTerms() re-derives the semester from the week numbers.
  let staleCrossSem = 0;
  for (let i = 0; i < allClasses.length; i++) {
    for (let j = i + 1; j < allClasses.length; j++) {
      const A = allClasses[i];
      const B = allClasses[j];
      if (A.code === B.code) continue;
      const a = { ...A.cls, term: undefined };
      const b = { ...B.cls, term: undefined };
      const ta = classTerms(a);
      const tb = classTerms(b);
      if (!ta.length || !tb.length) continue;
      if (!ta.some((t) => tb.includes(t)) && classesClash(a, b)) staleCrossSem++;
    }
  }
  if (!staleCrossSem)
    console.log("  OK — same result with cached payloads that lack the term field (weeks fallback).");
  else
    console.log(`  FAIL — ${staleCrossSem} cross-semester false clashes when the term field is missing.`);

  // ---- 6. "Show more plans" dedupe
  console.log("\n[6] Show-more dedupe (skip set returns only new plans):");
  let showMoreFails = 0;
  for (const sem of ["1", "2", "all"]) {
    const shown = new Set();
    let batches = 0;
    let newPlans = 0;
    let exhausted = false;
    for (let round = 0; round < 40; round++) {
      const batch = findPlans(30, sem, 4000, false, 6, shown);
      if (!batch.length) { exhausted = batches > 0; break; }
      batches++;
      newPlans += batch.length;
      for (const p of batch) {
        const key = p.modules.map((m) => m.code).sort().join(",");
        if (shown.has(key)) {
          showMoreFails++;
          console.log(`  FAIL — duplicate plan returned (sem=${sem}): ${key}`);
        }
        shown.add(key);
      }
      if (batches >= 40) break;
    }
    if (showMoreFails) break;
    console.log(`  sem=${sem}: ${batches} batch(es), ${newPlans} unique plans total${exhausted ? " (search space exhausted)" : ""} — all unique`);
  }
  if (!showMoreFails) console.log("  OK — repeated show-more calls never return a plan already shown.");

  // ---- 6c. preference filters + client/server rule agreement
  console.log("\n[6c] Preference filters and exam-rule agreement:");
  let prefFails = 0;
  {
    // (a) the catalogue's exported assessment rows must reproduce the served
    // exam map exactly (client rule == server rule, modulo timetable-only
    // rows like COMP47970)
    // `themes` was snapshotted before the assessments call above populated the
    // stored map, so on a cold store the snapshot legitimately carries no
    // c.assessments yet: the catalogue's v8 backfill can only fill them from a
    // map that already exists. Re-read once before concluding the export is
    // broken — otherwise the first run after a cold start reports a false
    // failure and an identical second run reports success.
    let catalogueThemes = themes;
    // Set only when the catalogue could not be read at all. That is different
    // from reading it and finding no assessments, and only the second is
    // evidence that the export is broken.
    let catalogueReadError = null;
    const themesWithAssess = (ts) =>
      (ts || []).some((t) => (t.courses || []).some((c) => Array.isArray(c.assessments) && c.assessments.length));
    if (!themesWithAssess(catalogueThemes)) {
      // The re-read can land on a keep-alive socket the server has just closed,
      // which arrives as "fetch failed". Retry a few times before concluding
      // anything, so a network blip is not reported as a broken export.
      for (let attempt = 0; attempt < 3 && !themesWithAssess(catalogueThemes); attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 1000));
        try {
          const recat = await getJson(`${BASE}/.netlify/functions/catalogue`);
          catalogueThemes = Array.isArray(recat) ? recat : recat.themes;
          if (themesWithAssess(catalogueThemes)) {
            console.log("  note — catalogue re-read: assessments appeared after the scrape (cold store)");
          }
        } catch (e) {
          if (attempt === 2) {
            catalogueReadError = e.message;
            console.log(`  note — catalogue re-read failed after 3 attempts: ${e.message}`);
          }
        }
      }
    }
    const catalogueAssess = (catalogueThemes || [])
      .flatMap((t) => t.courses)
      .filter((c) => Array.isArray(c.assessments) && c.assessments.length);
    if (!catalogueAssess.length) {
      if (catalogueReadError) {
        // The catalogue was never read, so its export was not checked. The
        // served map is still verified against a fresh scrape in [7].
        console.log("  note — catalogue export not checked: the re-read failed; the served map is verified in [7]");
      } else {
        // No rows can also mean the assessments map never finished its cold
        // build. Check the map before blaming the catalogue export.
        let assessNow = null;
        try { assessNow = await getJson(`${BASE}/.netlify/functions/assessments`); } catch (e) { /* offline */ }
        if (!assessmentMapReady(assessNow)) {
          incompleteErrorCount++;
          console.log(
            `  FAIL — catalogue has no assessment rows because the served assessment map is not ready (${assessmentMapState(assessNow)}); this is a cold-start timing failure, not an export defect.`
          );
        } else {
          prefFails++;
          console.log("  FAIL — catalogue carries no assessment rows (assessment export broken)");
        }
      }
    } else {
      const mism = [];
      for (const c of catalogueAssess) {
        const code = CSNLCore.parseCourseName(c.name).key;
        const client = c.assessments.some(
          (a) =>
            /^\s*exam/i.test(a.description || "") &&
            (/end\s+of\s+(the\s+)?(trimester|semester)/i.test(a.timing || "") || /\bfinal\s+exam/i.test(a.description || ""))
        );
        if (!!assessmentExamMap.get(code) !== client) mism.push(code);
      }
      const explainable = mism.filter((code) => {
        // timetable-row-only modules are legitimately map-true while the page
        // rows say false — verify each one really has an EXAM/EXM row
        const d = live.get(code);
        return moduleHasExam(d);
      });
      const real = mism.filter((code) => !explainable.includes(code));
      if (real.length) {
        prefFails++;
        console.log(`  FAIL — client rule disagrees with the served exam map for: ${real.join(", ")}`);
      } else {
        console.log(`  OK — ${catalogueAssess.length} exported assessments agree with the served exam map${explainable.length ? ` (${explainable.length} timetable-only exception${explainable.length > 1 ? "s" : ""} explained)` : ""}.`);
      }
    }
    // (b) preference filters: each must constrain the pool it applies to
    const poolBase = planPool("1", false).map((p) => p.code);
    if (poolBase.length === 0) {
      // With all timetable fetches failed, planPool returns nothing. An empty
      // pool cannot prove or disprove either filter; report the real upstream
      // failure instead of two false "filter removed nothing" findings.
      if (bad.length > 0 || upstreamErrorCount > 0 || incompleteErrorCount > 0) {
        console.log("  SKIP — preference filters not checked: the semester 1 timetable pool is empty because timetable data is unavailable (upstream failure)");
      } else {
        prefFails++;
        console.log("  FAIL — preference filter check has an empty semester 1 timetable pool (no timetable rows)");
      }
      prefs.noEarly = false;
      prefs.noFriday = false;
      prefs.maxPerDay = 0;
    } else {
      prefs.noEarly = true;
      const poolNoEarly = planPool("1", false).map((p) => p.code);
      prefs.noEarly = false;
      prefs.noFriday = true;
      const poolNoFriday = planPool("1", false).map((p) => p.code);
      prefs.noFriday = false;
      prefs.maxPerDay = 2;
      prefs.maxPerDay = 0;
      const badNoEarly = poolNoEarly.filter((code) => {
        const d = live.get(code);
        return d.classes.some((cls) => timeToMinutes(cls.startTime) < 10 * 60);
      });
      const badNoFriday = poolNoFriday.filter((code) => {
        const d = live.get(code);
        return d.classes.every((cls) => cls.day === "Fri");
      });
      if (badNoEarly.length) { prefFails++; console.log(`  FAIL — no-9am pool contains all-early modules: ${badNoEarly.join(", ")}`); }
      else if (poolNoEarly.length >= poolBase.length) { prefFails++; console.log("  FAIL — no-9am filter removed nothing (filter not applied?)"); }
      else console.log(`  OK — no-9am filter: ${poolBase.length} -> ${poolNoEarly.length} modules, none with a pre-10:00 sitting.`);
      if (badNoFriday.length) { prefFails++; console.log(`  FAIL — no-Friday pool contains Friday-only modules: ${badNoFriday.join(", ")}`); }
      else if (poolNoFriday.length >= poolBase.length) { prefFails++; console.log("  FAIL — no-Friday filter removed nothing (filter not applied?)"); }
      else console.log(`  OK — no-Friday filter: ${poolBase.length} -> ${poolNoFriday.length} modules, none Friday-only.`);
    }
    if (prefs.maxPerDay !== 0) { prefFails++; console.log("  FAIL — maxPerDay pref not restored"); }
  }
  if (!prefFails) console.log("  OK — preference filters and exam-rule agreement verified.");

  // ---- 6b. workload ranking (mirror of app.js planWorkload ordering)
  // Plans with equal credit fit must be ordered by fewest distinct days on
  // campus (then fewer sessions, then fewer modules) — the "2 days/wk beats
  // 3 days/wk at the same credits" promise the UI badge makes.
  console.log("\n[6b] Workload ranking (fewest days on campus wins ties):");
  let wlFails = 0;
  {
    const wlDays = (modules) => {
      const days = new Set();
      for (const m of modules) for (const cls of m.data.classes) if (DAYS.includes(cls.day)) days.add(cls.day);
      return days.size;
    };
    // Applies to both plan kinds — the no-exam builder shares findPlans and
    // its ranking, and the UI promises "fewest days on campus first" on both.
    const checkOrder = (label, plans) => {
      if (!plans.length) {
        console.log(`  WARN — no ${label} plans found to workload-check`);
        return;
      }
      for (let i = 1; i < plans.length; i++) {
        const a = plans[i - 1];
        const b = plans[i];
        const da = wlDays(a.modules);
        const db = wlDays(b.modules);
        const worse =
          b.diff < a.diff ||
          (b.diff === a.diff && db < da) ||
          (b.diff === a.diff && db === da && b.modules.length < a.modules.length);
        if (worse) {
          wlFails++;
          console.log(`  FAIL — ${label} plan ranking broke the workload order at positions ${i - 1}->${i}`);
          return;
        }
      }
      const daysList = plans.map((p) => wlDays(p.modules)).join(", ");
      console.log(`  OK — ${plans.length} ${label} plans ordered by credit fit, then days on campus (${daysList}).`);
    };
    checkOrder("regular", findPlans(30, "1", 4000, false, 6, new Set()));
    checkOrder("no-exam", findPlans(30, "1", 4000, true, 6, new Set()));
  }

  // ---- 7. per-module exam-verdict audit (missed vs correctly excluded)
  // Re-scrapes every catalogue module page independently of the assessments
  // function, derives each verdict with hasFinalExam(), and cross-checks the
  // result against the map the function actually serves, module by module.
  // The baseline counts come from that served map and the live catalogue, not
  // from a recorded number, so an upstream module swap cannot leave it stale.
  console.log("\n[7] Exam-verdict audit (every catalogue module page, missed vs correctly excluded):");
  let auditFails = 0;
  try {
    const { runAudit } = require("./audit-exam-verdicts.js");
    const audit = await runAudit();
    const auditErrors = classifyErrors(
      audit.errorDetails || new Map(audit.errors.map((code) => [code, "unknown"]))
    );
    if (auditErrors.upstream.length) {
      upstreamErrorCount += auditErrors.upstream.length;
      console.log(`  UPSTREAM FAILURE — ${upstreamSummary(auditErrors, "module page(s)")}`);
      console.log(`    affected: ${auditErrors.upstream.map((x) => x.code).sort().join(", ")}`);
    }
    if (auditErrors.other.length) {
      auditFails += auditErrors.other.length;
      console.log(`  FAIL — ${auditErrors.other.length} module page(s) could not be fetched: ${auditErrors.other.map((x) => x.code).sort().join(", ")}`);
      for (const item of auditErrors.other) console.log(`    ${item.code}: ${item.message}`);
    }
    if (audit.errors.length && audit.errorDetails) {
      const reasons = new Map();
      for (const code of audit.errors) {
        const r = String(audit.errorDetails.get(code) || "unknown");
        if (!reasons.has(r)) reasons.set(r, []);
        reasons.get(r).push(code);
      }
      for (const [reason, list] of reasons) {
        console.log(`    ${list.length}× ${reason} (e.g. ${list.slice(0, 3).join(", ")})`);
      }
    }
    if (audit.nodata.length) {
      // runAudit only puts a code in nodata when the page was fetched cleanly
      // but had no Assessment Strategy table. A real missing table still fails.
      auditFails += audit.nodata.length;
      console.log(`  FAIL — ${audit.nodata.length} module page(s) have no Assessment Strategy table: ${audit.nodata.sort().join(", ")}`);
    }
    // (a) served map must equal the fresh independent scrape. A cold-start
    // warming payload has zero results; counting that as "served=no-data" for
    // every module would report a server timing failure as 69 data drift finds.
    let assessServed = null;
    try { assessServed = await getJson(`${BASE}/.netlify/functions/assessments`); } catch (e) { /* offline */ }
    const servedReady = assessmentMapReady(assessServed);
    if (servedReady) {
      const fresh = audit.verdicts;
      const freshErrors = new Set(audit.errors);
      const mism = [];
      const extra = [];
      for (const [code, v] of fresh) {
        const r = assessServed.results[code];
        if (!r || r.status !== "ok" || !!r.hasFinalExam !== v) mism.push(`${code}: served=${r && r.status === "ok" ? !!r.hasFinalExam : "no-data"} fresh=${v}`);
      }
      for (const code of Object.keys(assessServed.results)) {
        // A module whose fresh page fetch failed is unknown, not evidence that
        // the served map invented a module. It is already reported upstream.
        if (!fresh.has(code) && !freshErrors.has(code)) extra.push(code);
      }
      if (mism.length || extra.length) {
        auditFails += mism.length + extra.length;
        for (const m of mism.slice(0, 10)) console.log(`  FAIL — served map disagrees with the fresh scrape: ${m}`);
        if (mism.length > 10) console.log(`  FAIL — …and ${mism.length - 10} more mismatches`);
        if (extra.length) console.log(`  FAIL — served map covers modules outside the audit: ${extra.join(", ")}`);
      } else if (fresh.size === 0 && freshErrors.size > 0) {
        console.log(`  SKIP — served-map comparison: the fresh scrape returned no verdicts (${freshErrors.size} upstream module-page failure(s))`);
      } else if (freshErrors.size > 0) {
        console.log(`  OK — served assessments map matches the fresh scrape for all ${fresh.size} fetched module(s) (v${assessServed.v}); ${freshErrors.size} module(s) skipped because their fresh page could not be read`);
      } else {
        console.log(`  OK — served assessments map matches the fresh scrape for all ${fresh.size} modules (v${assessServed.v}).`);
      }
    } else if (assessServed) {
      incompleteErrorCount++;
      console.log(
        `  FAIL — served assessment map is not ready (${assessmentMapState(assessServed)}); the endpoint answered before the cold scrape finished. This is a cold-start timing failure of the local harness server, not data drift; give it more time (FUNCTION_BUDGET_MS) instead of treating the empty map as module data.`
      );
    } else {
      console.log("  WARN — assessments endpoint unavailable; served-map cross-check skipped");
    }
    // (b) the baseline is the real data: the served assessment map's counts
    // and the catalogue's module list. A drift here means hasFinalExam,
    // the served map or the catalogue has a bug.
    const freshComplete = audit.errors.length === 0;
    if (freshComplete) {
      if (audit.included.length + audit.excluded.length !== audit.codes.length) {
        auditFails++;
        console.log(
          `  FAIL — verdicts cover ${audit.included.length + audit.excluded.length} modules but the live catalogue has ${audit.codes.length}.`
        );
      }
    } else {
      console.log(
        `  SKIP — verdict coverage not checked: ${audit.errors.length} module page(s) could not be fetched (upstream failure); the catalogue has ${audit.codes.length} modules.`
      );
    }
    if (servedReady) {
      if (!freshComplete) {
        console.log("  SKIP — served assessment counts not compared: the fresh scrape is incomplete (upstream failure).");
      } else {
        const servedEntries = Object.values(assessServed.results);
        const servedOk = servedEntries.filter((r) => r && r.status === "ok");
        const servedIncluded = servedOk.filter((r) => r.hasFinalExam).length;
        const servedExcluded = servedOk.length - servedIncluded;
        const servedNoData = servedEntries.length - servedOk.length;
        if (servedNoData > 0) {
          auditFails++;
          console.log(`  FAIL — the served assessment map has ${servedNoData} module(s) without a clean page read.`);
        }
        if (audit.included.length !== servedIncluded || audit.excluded.length !== servedExcluded) {
          auditFails++;
          console.log(
            `  FAIL — verdict counts disagree with the served assessment map: fresh ${audit.included.length} exam / ${audit.excluded.length} exam-free vs served ${servedIncluded} / ${servedExcluded}.`
          );
        } else if (servedNoData === 0 && audit.included.length + audit.excluded.length === audit.codes.length) {
          console.log(
            `  OK — verdict counts come from the real data: ${audit.included.length} with a final exam, ${audit.excluded.length} correctly exam-free, all ${audit.codes.length} live catalogue modules covered.`
          );
        }
      }
    } else if (assessServed) {
      console.log("  SKIP — served assessment counts not compared: the served map is not ready (cold-start timing failure, reported above).");
    } else {
      console.log("  WARN — served baseline map unavailable; count check skipped");
    }
  } catch (e) {
    auditFails++;
    console.log(`  FAIL — exam-verdict audit could not run: ${e.message}`);
  }

  // ---- summary
  console.log("\n================ SUMMARY ================");
  const noTt = all.filter((m) => !(live.get(m.code) && live.get(m.code).classes && live.get(m.code).classes.length));
  console.log(`Modules with a live timetable: ${withClasses.length}/${all.length}`);
  console.log(`No timetable yet: ${noTt.map((m) => m.code).join(", ") || "none"}`);
  console.log(`Impossible pairs: ${impossible.length}`);
  console.log(`Internal clashes: ${internal}`);
  console.log(`Exam-sitting clashes: ${sittingClashes}`);
  console.log(`Cross-semester false clashes: ${crossSem}`);
  console.log(`Data-quality problems: ${problems.length}`);
  if (bad.length) console.log(`Timetable fetch errors: ${bad.join(", ")}`);
  if (upstreamErrorCount) console.log(`Upstream UCD source errors: ${upstreamErrorCount} (not an app defect)`);
  if (incompleteErrorCount) console.log(`Incomplete cold-response result(s): ${incompleteErrorCount} (local server answered before UCD finished; not data drift)`);
  const appFailed = Boolean(
    problems.length || planFails || noExamFails || crossSem || showMoreFails || wlFails || prefFails || auditFails || sittingFails || fetchFails
  );
  const failed = appFailed || upstreamErrorCount > 0 || incompleteErrorCount > 0;
  console.log(
    failed
      ? upstreamErrorCount > 0 && !appFailed
        ? "RESULT: UPSTREAM FAILURE — UCD source failed; no app defect found"
        : incompleteErrorCount > 0 && !appFailed
          ? "RESULT: INCOMPLETE — local server answered before UCD finished; not data drift"
          : "RESULT: FAILURES FOUND"
      : "RESULT: ALL CHECKS PASSED"
  );
  // The nightly workflow runs this script as its job step, so the exit status is
  // the only thing that decides red or green. Printing FAILURES FOUND and still
  // exiting 0 made a failing harness look like a passing one.
  if (failed) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((e) => {
    console.error("Harness failed:", e);
    process.exit(1);
  });
}

module.exports = { fetchTimetables };
