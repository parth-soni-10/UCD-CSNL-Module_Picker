/**
 * CSNL core tests: the rules the page, the plan engine and the harness share.
 *
 *   node --test tests/csnl-core.test.mjs
 *
 * Each case is a fixture from the repository itself: the committed module list
 * and a real excerpt of an older one, saved plans in the shapes the picker has
 * written, and the page's own rules list.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const core = require("../csnl-core.js");

const read = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");

// ---------------------------------------------------------------------------
// Item 324: one parser for the module list
// ---------------------------------------------------------------------------

test("one parser reads a course name the same way everywhere", () => {
  assert.deepEqual(core.parseCourseName("Text Analytics (COMP41730)"), {
    title: "Text Analytics",
    code: "COMP41730",
    key: "COMP41730",
  });
  // A title with its own bracket: the code is the LAST group.
  assert.deepEqual(core.parseCourseName("Data (Science) and Ethics (COMP40010)"), {
    title: "Data (Science) and Ethics",
    code: "COMP40010",
    key: "COMP40010",
  });
  // A slash in the title, as UCD writes it.
  assert.equal(core.parseCourseName("Artificial / Human Intelligence (COMP41760)").key, "COMP41760");
  // A name with no code at all keeps the text as the code, as before.
  assert.equal(core.parseCourseName("COMP30960").code, "COMP30960");
  assert.equal(core.parseCourseName("").key, "");
});

test("one parser reads the committed list from each year", async () => {
  // This year's list: the full committed modules.json, the shape the fallback
  // serves (a bare array of themes).
  const current = JSON.parse(await read("modules.json"));
  assert.ok(Array.isArray(current), "modules.json is the array shape");
  const themes = core.parseCatalogue(current);
  const courses = themes.flatMap((t) => t.courses);
  assert.ok(courses.length > 60, `expected a real list, got ${courses.length}`);
  for (const course of courses) {
    assert.match(course.key, /^[A-Z]{2,5}\d{3,6}$/, `${course.name} has no readable code`);
    assert.ok(course.title.length > 0, `${course.name} has no title`);
  }

  // An older year's list, as the picker first shipped it: the same name text,
  // a different set of modules. Both are accepted by the one parser.
  const old = [
    { theme: "Computer Science", courses: [
      { name: "Human Computer Interaction (COMP30960)", credits: 5, kind: "core", semester: "1" },
      { name: "Introduction to Cognitive Psychology (COMP40250)", credits: 5, kind: "optional", semester: "1" },
    ] },
  ];
  const oldThemes = core.parseCatalogue(old);
  assert.deepEqual(oldThemes[0].courses.map((c) => c.key), ["COMP30960", "COMP40250"]);
  assert.equal(oldThemes[0].courses[0].title, "Human Computer Interaction");

  // The live service answers { themes, year }; the same parser reads it.
  const live = core.parseCatalogue({ themes: current, year: 2026, generatedAt: "2026-09-01T10:00:00.000Z" });
  assert.equal(live.length, themes.length);
  assert.equal(live[0].courses[0].key, themes[0].courses[0].key);
});

/** The source of one top-level function in a file, by brace matching. */
function functionSource(text, name) {
  const start = text.indexOf(`function ${name}(`);
  assert.ok(start !== -1, `${name} is not in the file`);
  let depth = 0;
  for (let i = text.indexOf("{", start); i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  throw new Error(`${name} has no closing brace`);
}

// ---------------------------------------------------------------------------
// Item 325: one credit total
// ---------------------------------------------------------------------------

// Saved plans in the shapes the picker has stored: a module ticked through two
// offerings, a plan carried in from an older share link, and a code the list no
// longer holds.
const CREDITS = { COMP40001: 5, COMP40002: 10, COMP40003: 5, COMP40004: 20 };
const creditsOf = (code) => CREDITS[code] || 0;
const savedPlans = [
  { name: "two offerings of one module", sel: [
    { code: "COMP40001", offeringKey: "Mon|10:00|LEC|1" },
    { code: "COMP40001", offeringKey: "Tue|10:00|LEC|2" },
    { code: "COMP40002", offeringKey: "Wed|11:00|LEC|1" },
  ], total: 15 },
  { name: "an old plan of plain codes", sel: ["COMP40003", "COMP40004"], total: 25 },
  { name: "a code the list no longer holds", sel: [
    { code: "COMP40001", offeringKey: "Mon|10:00|LEC|1" },
    { code: "ZZZZ9999", offeringKey: "Mon|10:00|LEC|1" },
  ], total: 5 },
  { name: "an empty plan", sel: [], total: 0 },
];

test("one credit total gives the same number for every saved plan", () => {
  for (const plan of savedPlans) {
    // An independent sum: the distinct codes' credits, added by hand.
    const distinct = [...new Set(plan.sel.map((s) => (typeof s === "string" ? s : s.code)))];
    const expected = distinct.reduce((sum, code) => sum + creditsOf(code), 0);
    assert.equal(expected, plan.total, plan.name);
    assert.equal(core.selectionCredits(plan.sel, creditsOf), plan.total, plan.name);
    // The plan engine reads a plan the same way, so its number matches too.
    const { findBestPlan } = require("../best-plan.js");
    if (plan.sel.length) {
      const codes = distinct.filter((code) => CREDITS[code]);
      const report = findBestPlan({
        semester: "1",
        targetCredits: plan.total,
        needed: codes,
        modules: codes.map((code, i) => ({
          code,
          credits: CREDITS[code],
          sems: ["1"],
          classes: [{ day: ["Mon", "Tue", "Wed"][i % 3], startTime: `1${i}:00`, endTime: `1${i}:50`, type: "LEC", weeks: [1] }],
        })),
      });
      assert.equal(report.plan.credits, plan.total, `${plan.name}: the plan engine agrees`);
    }
  }
});

test("the page shows the one credit total everywhere it shows a total", async () => {
  const app = await read("app.js");
  for (const caller of ["renderSummary", "renderPrintInfo", "renderTotalWarning"]) {
    const body = functionSource(app, caller);
    assert.match(body, /selectedCredits\(\)/, `${caller} must use the one total`);
    assert.ok(!/credits\s*\+=/.test(body), `${caller} must not add credits itself`);
  }
  const sums = app.match(/credits\s*\+=/g) || [];
  assert.equal(sums.length, 0, "no other place in app.js adds credits up");
});

// ---------------------------------------------------------------------------
// Item 326: one list of the year and stage values
// ---------------------------------------------------------------------------

test("the academic year advances on 1 August", () => {
  assert.equal(core.academicYear(new Date(2026, 6, 31)), 2025); // 31 July
  assert.equal(core.academicYear(new Date(2026, 7, 1)), 2026); // 1 August
  assert.equal(core.academicYear(new Date(2026, 0, 15)), 2025); // January
  assert.equal(core.academicYear(new Date(2026, 11, 31)), 2026); // 31 December
});

test("shared timetable rules come from csnl-core and merge rows without drift", async () => {
  const data = {
    classes: [
      { day: "Mon", startTime: "10:00", endTime: "11:00", type: "LEC", offering: "1", weeks: [1, 2], term: "1", firstDate: "07 Sep 2026", lastDate: "14 Sep 2026" },
      { day: "Mon", startTime: "10:00", endTime: "11:00", type: "LEC", offering: "1", weeks: [20], term: "2", firstDate: "11 Jan 2027", lastDate: "18 Jan 2027" },
    ],
  };
  const merged = core.normalizeTimetable(data);
  assert.equal(merged.classes.length, 1, "same offering key merges");
  assert.deepEqual(merged.classes[0].weeks, [1, 2, 20]);
  assert.equal(merged.classes[0].term, "1, 2");
  assert.equal(merged.classes[0].firstDate, "07 Sep 2026");
  assert.equal(merged.classes[0].lastDate, "18 Jan 2027");
  assert.equal(core.offeringKey(merged.classes[0]), "Mon|10:00|LEC|1");
  assert.equal(core.timeToMinutes("10:30"), 630);
  assert.equal(core.isExamSitting({ type: "exm" }), true);
  assert.equal(core.isExamSitting({ type: "LEC" }), false);
  assert.equal(core.moduleHasExam(data), false);
  assert.equal(core.moduleHasExam({ classes: [{ type: "EXAM" }] }), true);
  assert.equal(
    core.isAlternativeGroup(
      { day: "Fri", startTime: "11:00", endTime: "11:50", type: "PRA" },
      { day: "Fri", startTime: "11:00", endTime: "11:50", type: "PRA", offering: "2" }
    ),
    true
  );

  const app = await read("app.js");
  const harness = await read("tools/test-timetables.js");
  const engine = await read("best-plan.js");
  for (const name of ["offeringKey", "normalizeTimetable", "timeToMinutes", "classTerms", "isExamSitting", "moduleHasExam", "isAlternativeGroup", "moduleLevel"]) {
    assert.ok(app.includes(`CSNLCore.${name}`), `app.js derives ${name} from csnl-core`);
    assert.ok(harness.includes(name), `the harness uses ${name}`);
    assert.ok(!new RegExp(`function ${name}\\(`).test(app), `app.js has no duplicate ${name}`);
    assert.ok(!new RegExp(`function ${name}\\(`).test(harness), `the harness has no duplicate ${name}`);
  }
  assert.ok(engine.includes("core.timeToMinutes"));
  assert.ok(engine.includes("core.isExamSitting"));
  assert.ok(!/function isExamSitting\(/.test(engine));
});

test("the year label rolls the century over, and the page, the harness and the engine agree", async () => {
  assert.equal(core.yearLabel(2026), "2026/27");
  assert.equal(core.yearLabel(1999), "1999/00");
  assert.equal(core.yearLabel(2099), "2099/00");

  // The year arithmetic is written once, in csnl-core.js.
  const app = await read("app.js");
  const harness = await read("tools/test-timetables.js");
  assert.equal((app.match(/% 100/g) || []).length, 0, "app.js must take the label from the core");
  assert.equal((harness.match(/% 100/g) || []).length, 0, "the harness must take the label from the core");
  assert.ok(!/getMonth\(\) >= 7/.test(app), "app.js must take the year rule from the core");
});

test("the server's year rule is the page's year rule, not a second copy", async () => {
  // The catalogue and timetable functions read csnl-core.js through _ucd.js.
  const { currentCatalogueYear } = require("../netlify/functions/_ucd.js");
  assert.equal(currentCatalogueYear(), core.academicYear(new Date()));

  const ucd = await read("netlify/functions/_ucd.js");
  const timetable = await read("netlify/functions/timetable.js");
  assert.match(ucd, /require\(["']\.\.\/\.\.\/csnl-core\.js["']\)/, "_ucd.js must load the shared core");
  assert.match(functionSource(ucd, "currentCatalogueYear"), /academicYear\(/, "the server must call the shared year rule");
  assert.ok(!/getMonth\(\) >= 7/.test(ucd), "_ucd.js must not keep its own year rule");
  assert.ok(!/%\s*100/.test(timetable), "timetable.js must take the year label from the core");
});

test("the limits are one list, and the page's rules state the same numbers", async () => {
  assert.deepEqual(core.LIMITS, {
    yearTarget: 90,
    taught: 60,
    warnLow: 60,
    warnHigh: 120,
    maxLevel3: 20,
    maxNonComp: 15,
  });

  // The words a student reads in the rules list must agree with the numbers
  // the code enforces; a change to one without the other fails here.
  const html = await read("index.html");
  const rules = /<ul class="best-plan-rules"[\s\S]*?<\/ul>/.exec(html)?.[0] || "";
  assert.ok(rules, "the rules list must stay in index.html");
  assert.match(rules, new RegExp(`${core.LIMITS.taught} taught credits in the year`));
  assert.match(rules, new RegExp(`at most ${core.LIMITS.maxLevel3} credits at Level 3 or below`));
  assert.match(rules, new RegExp(`at most ${core.LIMITS.maxNonComp} credits from non-COMP modules`));

  // The plan engine and the page read the same list.
  const app = await read("app.js");
  const engine = await read("best-plan.js");
  assert.match(app, /CSNLCore\.LIMITS/);
  assert.match(engine, /core\.LIMITS\.maxLevel3/);
  assert.ok(!/var MAX_LEVEL3 = 20;/.test(engine), "best-plan.js must not repeat the cap");
});

// ---------------------------------------------------------------------------
// Item 327: one migration for a saved plan from an older version
// ---------------------------------------------------------------------------

test("a saved plan from an older version is migrated, not rejected", async () => {
  // The example is a real old saved plan: plain codes, a code with no offering
  // key, an early "key" field, and a value that is not a list.
  const old = JSON.parse(await read("tests/fixtures/saved-plan-old.json"));
  const migrated = core.migrateSelection(old);

  assert.deepEqual(Object.keys(migrated), ["Default Timetable", "Third"]);
  assert.deepEqual(migrated["Default Timetable"], [
    { code: "COMP30960", offeringKey: "" },
    { code: "COMP40250", offeringKey: "" },
    { code: "COMP41730", offeringKey: "Mon|10:00|LEC|1" },
  ]);
  assert.deepEqual(migrated["Third"], []);

  // An old export (no app field) migrates through the same call, and a code
  // that is not on the current list is dropped when a list is given.
  const exported = { selection: { "Default Timetable": ["COMP30960", "ZZZZ9999"] } };
  const kept = core.migrateSelection(exported, (code) => code === "COMP30960");
  assert.deepEqual(kept["Default Timetable"], [{ code: "COMP30960", offeringKey: "" }]);
});

test("an old share link (a code with no offering key) still loads", () => {
  assert.deepEqual(core.migrateSelectionEntry("COMP30960"), { code: "COMP30960", offeringKey: "" });
  assert.deepEqual(core.migrateSelectionEntry({ code: "comp30960" }), { code: "COMP30960", offeringKey: "" });
  assert.deepEqual(core.migrateSelectionEntry({ code: "COMP30960", key: "Mon|10:00|LEC|1" }), {
    code: "COMP30960",
    offeringKey: "Mon|10:00|LEC|1",
  });
  assert.equal(core.migrateSelectionEntry(null), null);
  assert.equal(core.migrateSelectionEntry({ offeringKey: "Mon|10:00|LEC|1" }), null);
  assert.deepEqual(core.migrateSelection("not a plan"), {});
  assert.deepEqual(core.migrateSelection(null), {});
});

test("the page loads and imports through the one migration", async () => {
  const app = await read("app.js");
  assert.match(functionSource(app, "loadState"), /CSNLCore\.migrateSelection\(/);
  assert.match(functionSource(app, "importSelectionFile"), /CSNLCore\.migrateSelection\(/);
  assert.match(functionSource(app, "decodeSelection"), /CSNLCore\.migrateSelectionEntry\(/);
});

// ---------------------------------------------------------------------------
// Item 328: one rule for when a module is unavailable
// ---------------------------------------------------------------------------

const semesterModule = (over = {}) => ({
  code: "COMP40001",
  credits: 5,
  sems: ["1"],
  classes: [{ day: "Mon", startTime: "10:00", endTime: "11:00", type: "LEC", weeks: [1, 2] }],
  ...over,
});

test("one rule says when a module cannot be taken", () => {
  assert.equal(core.moduleUnavailableReason(semesterModule(), "1"), null);
  assert.equal(core.moduleUnavailableReason(semesterModule(), "all"), null);
  assert.equal(core.moduleUnavailableReason(semesterModule({ full: true }), "1"), "is full");
  assert.equal(
    core.moduleUnavailableReason(semesterModule({ running: false }), "1"),
    "is not running this year"
  );
  assert.equal(
    core.moduleUnavailableReason(semesterModule(), "2"),
    "does not run in Semester 2"
  );
  assert.equal(
    core.moduleUnavailableReason(semesterModule({ classes: [] }), "1"),
    "has no published timetable"
  );
  assert.equal(core.moduleUnavailableReason(null, "1"), "has no published timetable");

  // No catalogue semester: the classes decide, by UCD's week rule.
  const fromClasses = semesterModule({ sems: [] });
  assert.equal(core.moduleUnavailableReason(fromClasses, "1"), null);
  assert.equal(core.moduleUnavailableReason(fromClasses, "2"), "does not run in Semester 2");
  const spring = semesterModule({ sems: [], classes: [{ day: "Tue", startTime: "10:00", endTime: "11:00", type: "LEC", weeks: [20, 21] }] });
  assert.equal(core.moduleUnavailableReason(spring, "2"), null);
  assert.equal(core.moduleUnavailableReason(spring, "1"), "does not run in Semester 1");
});

test("the rule is written once, and the page and the engine both ask it", async () => {
  const app = await read("app.js");
  const engine = await read("best-plan.js");
  const harness = await read("tools/test-timetables.js");
  assert.match(functionSource(app, "planPool"), /CSNLCore\.moduleUnavailableReason\(/);
  assert.match(engine, /var unavailableReason = core\.moduleUnavailableReason;/);
  for (const [name, text] of [
    ["app.js", app],
    ["best-plan.js", engine],
    ["tools/test-timetables.js", harness],
  ]) {
    assert.ok(!/is not running this year/.test(text), `${name} must not repeat the rule`);
    assert.ok(!/has no published timetable/.test(text), `${name} must not repeat the rule`);
  }
});

// ---------------------------------------------------------------------------
// Item 329: one builder for the copied link
// ---------------------------------------------------------------------------

test("the page's query is built once, from one place", () => {
  assert.equal(core.pageQuery({}), "");
  assert.equal(core.pageQuery({ q: "machine learning", t: "", tm: "", s: "" }), "q=machine%20learning");
  assert.equal(
    core.pageQuery({ q: "ai", t: "Second", tm: "2", s: "COMP30960:Mon.10:00.LEC.1" }),
    "q=ai&t=Second&tm=2&s=COMP30960%3AMon.10%3A00.LEC.1"
  );
  // A 0 or false value is data, not an empty field.
  assert.equal(core.pageQuery({ tm: "0" }), "tm=0");
});

test("the address bar and the copied link come from the one builder", async () => {
  const app = await read("app.js");
  assert.equal((app.match(/function pageUrl\(/g) || []).length, 1, "one builder");
  assert.match(functionSource(app, "syncUrl"), /history\.replaceState\(null, "", pageUrl\(\)\)/);
  const copy = functionSource(app, "copyShareLink");
  assert.match(copy, /pageUrl\(\)/, "the copy must use the builder");
  assert.ok(!/const url = location\.href/.test(copy), "the copy must not read the address bar as text");
});

test("the parser drops a course it cannot read instead of inventing a code", () => {
  const themes = core.parseCatalogue([
    { theme: "A", courses: [{ name: "Good Module (COMP40001)", credits: 5 }, { credits: 5 }, null] },
    { theme: "B" },
    null,
  ]);
  assert.equal(themes.length, 2);
  assert.equal(themes[0].courses.length, 1);
  assert.equal(themes[1].courses.length, 0);
  assert.deepEqual(core.parseCatalogue(null), []);
  assert.deepEqual(core.parseCatalogue({ year: 2026 }), []);
});

// ---------------------------------------------------------------------------
// One required session per class type and offering
// ---------------------------------------------------------------------------

test("classSessionGroups keeps every required session and parallel offerings apart", () => {
  const groups = core.classSessionGroups([
    { type: "LEC", offering: "1", day: "Thu" },
    { type: "LEC", offering: "1", day: "Tue" },
    { type: "PRA", offering: "1", day: "Thu" },
    { type: "PRA", offering: "2", day: "Fri" },
    { type: "TUT", day: "Mon" },
    { type: "TUT", day: "Tue" },
  ]);
  assert.deepEqual(groups.map((g) => g.type), ["LEC", "PRA", "TUT"]);
  const lec = groups.find((g) => g.type === "LEC");
  assert.equal(lec.options.length, 1, "two meetings of offering 1 are one choice");
  assert.equal(lec.options[0].length, 2);
  const pra = groups.find((g) => g.type === "PRA");
  assert.equal(pra.options.length, 2, "offering 1 and offering 2 are parallel");
  assert.equal(pra.options[0][0].day, "Thu");
  assert.equal(pra.options[1][0].day, "Fri");
  const tut = groups.find((g) => g.type === "TUT");
  assert.equal(tut.options.length, 2, "classes with no offering are their own choices");
  assert.deepEqual(core.classSessionGroups([]), []);
});

test("the page applies every required session when it applies a plan", async () => {
  const app = await read("app.js");
  assert.match(functionSource(app, "clashFreeAssignment"), /CSNLCore\.classSessionGroups\(/);
  assert.match(functionSource(app, "selectionEntriesFromPick"), /picked\[i\]/);
  for (const caller of ["applyPlan", "applyBestPlan", "loadComparison"]) {
    assert.match(
      functionSource(app, caller),
      /selectionEntriesFromPick\(/,
      `${caller} must apply every chosen session`
    );
  }
  assert.match(functionSource(app, "addThemeCores"), /defaultSelectionEntries\(/);
});

// ---------------------------------------------------------------------------
// Timetable-free state: status wording, card note, selection without times
// ---------------------------------------------------------------------------

test("the status pill only says Live when at least one module has class rows", () => {
  assert.match(
    core.timingStatus({ live: 12, none: 56, failed: 0, total: 68 }, { semester: "1", time: "18:30" }),
    /^Live UCD timings · 12\/68 modules · 56 no timetable yet · Semester 1 now · updated 18:30$/
  );
  const none = core.timingStatus({ live: 0, none: 68, failed: 0, total: 68 }, { semester: "1", time: "18:30" });
  assert.equal(none, "No live timetables · 0/68 modules · 68 no timetable yet · Semester 1 now · updated 18:30");
  assert.doesNotMatch(none, /Live UCD timings/);
  // Every request failed (the timetable endpoint returned 500).
  const failed = core.timingStatus({ live: 0, none: 0, failed: 68, total: 68 }, { semester: "1", time: "18:30" });
  assert.equal(failed, "Timetables unavailable · all 68 modules failed to load · Semester 1 now · updated 18:30");
  assert.doesNotMatch(failed, /Live/);
  // A partial failure never counts as live either.
  assert.match(
    core.timingStatus({ live: 0, none: 60, failed: 8, total: 68 }, {}),
    /^No live timetables · 0\/68 modules · 60 no timetable yet · 8 failed to load/
  );
});

test("the card note separates no timetable yet from no weekly schedule returned", () => {
  assert.equal(
    core.timetableNote({ found: true, year: "2026/27", classes: [], reason: "No timetable published for 2026/27" }),
    "UCD returned no weekly schedule for this module right now."
  );
  assert.equal(
    core.timetableNote({ found: true, year: "2026/27", classes: [], scheduleNote: "Contact hours only" }),
    "UCD returned no weekly schedule for this module right now."
  );
  assert.equal(core.timetableNote({ found: false }), "No timetable published yet.");
  // Finding 45: never repeat "No timetable published ..." as the second sentence.
  assert.equal(
    core.timetableNote({ found: false, year: "2026/27", reason: "No timetable published for 2026/27" }),
    "No timetable published for 2026/27 yet."
  );
  assert.equal(
    core.timetableNote({ found: false, year: "2026/27", reason: "Module not found on UCD Hub" }),
    "No timetable published for 2026/27 yet. Module not found on UCD Hub."
  );
});

test("a module without class rows can still be selected for credits and rules", async () => {
  const app = await read("app.js");
  const fallback = functionSource(app, "defaultSelectionEntries");
  assert.match(fallback, /if \(!classes\.length\) return \[\{ code, offeringKey: "" \}\];/);
  const card = functionSource(app, "renderCourseCard");
  assert.match(card, /Select without times/);
  assert.match(card, /data-key=""/);
  assert.match(card, /CSNLCore\.timetableNote\(data\)/);
  // The checkbox handler passes the empty key through to the selection.
  assert.match(
    app,
    /toggleOffering\(e\.target\.code \|\| e\.target\.dataset\.code, e\.target\.dataset\.key \|\| "", e\.target\.checked\)/
  );
  assert.match(functionSource(app, "toggleOffering"), /key = key \|\| "";/);
  // The page-level notice and its wording exist, and the notice is refreshed.
  const html = await read("index.html");
  assert.match(html, /id="no-times-notice"/);
  assert.match(functionSource(app, "refreshUI"), /renderTimingNotice\(\)/);
  const notice = functionSource(app, "renderTimingNotice");
  assert.match(notice, /no weekly class schedule for any of the/);
  assert.match(notice, /stats\.live > 0 \|\| pending > 0/);
});

test("the best plan and clash-free plan stop with one sentence when no module has class times", async () => {
  const app = await read("app.js");
  const run = functionSource(app, "runBestPlan");
  assert.match(run, /if \(timingStats\(\)\.live === 0\)/);
  assert.match(run, /No plan can be made: UCD has returned no weekly class times for any CSNL module right now\./);
  const render = functionSource(app, "renderBestPlan");
  assert.match(render, /if \(!p\.modules\.length\)/);
  const card = functionSource(app, "bestPlanCard");
  assert.match(card, /plan\.modules\.length/);
  assert.match(functionSource(app, "bestPlanWins"), /if \(report\.complete\) wins\.push\("meets every CSNL credit rule"\)/);
  const plans = functionSource(app, "renderPlans");
  assert.match(plans, /if \(timingStats\(\)\.live === 0\)/);
  assert.match(plans, /No timetable yet chip/);
  assert.match(plans, /No clash-free plans can be made/);
});

// ---------------------------------------------------------------------------
// Search and list filters (batch B)
// ---------------------------------------------------------------------------

test("the list and the dropdown use one search rule over title, code, description and comments", async () => {
  const raw = JSON.parse(await read("modules.json"));
  const courses = core.parseCatalogue(raw).flatMap((t) => t.courses);
  const stats = courses.filter((c) => core.searchMatches(c, "statistics"));
  assert.equal(stats.length, 4, "statistics matches the 4 modules that mention it");
  // None of them has "statistics" in its title or code: the hit comes from the description or comments.
  const titleOnly = courses.filter((c) => core.searchMatches({ title: c.title, code: c.code }, "statistics"));
  assert.equal(titleOnly.length, 0);
  assert.ok(stats.every((c) => /statistic/i.test(`${c.description || ""} ${c.comments || ""}`)));
  // Initials, code and title still match.
  assert.ok(core.searchMatches({ title: "Machine Learning", code: "COMP40001" }, "ml"));
  assert.ok(core.searchMatches({ title: "Text Analytics", code: "COMP41730" }, "comp41730"));
  assert.ok(core.searchMatches({ title: "Artificial Intelligence", code: "COMP41760" }, "ai"));
  assert.equal(core.searchMatches({ title: "Text Analytics", code: "COMP41730" }, ""), false);
});

test("search words for the exam-free filter are recognised", () => {
  for (const term of ["no exam", "No exam", "no exams", "without exam", "without final exam", "exam free", "exam-free", "examfree"]) {
    assert.equal(core.isExamFreeSearch(term), true, term);
  }
  for (const term of ["exam", "statistics", "no", "free", ""]) {
    assert.equal(core.isExamFreeSearch(term), false, term);
  }
});

test("the filter row state round-trips through the URL and filters the real list", async () => {
  const raw = JSON.parse(await read("modules.json"));
  const courses = core.parseCatalogue(raw).flatMap((t) => t.courses);
  assert.equal(core.filtersToParam(core.defaultListFilters()), "");
  assert.equal(core.listFiltersActive(core.defaultListFilters()), false);

  const all = core.filtersFromParam("");
  assert.deepEqual(all, core.defaultListFilters());
  assert.equal(courses.filter((c) => core.coursePassesFilters(c, all)).length, courses.length);

  const one = core.filtersFromParam("sem-autumn,core,5cr,level4");
  assert.deepEqual(one, { sem: "1", kind: "core", credits: "5", level: "4", nonComp: false });
  assert.equal(core.filtersToParam(one), "sem-autumn,core,5cr,level4");
  assert.equal(core.listFiltersActive(one), true);
  const picked = courses.filter((c) => core.coursePassesFilters(c, one));
  assert.ok(picked.length > 0);
  for (const c of picked) {
    assert.equal(c.kind, "core");
    assert.equal(c.credits, 5);
    assert.ok(c.semester.split(",").map((s) => s.trim()).includes("1"));
    assert.ok(Number(c.code.match(/\d+/)[0][0]) >= 4);
  }
  assert.ok(picked.some((c) => c.code === "COMP41730"));

  // Both means runs in both semesters only.
  const both = courses.filter((c) => core.coursePassesFilters(c, core.filtersFromParam("sem-both")));
  assert.ok(both.length > 0);
  assert.ok(both.every((c) => c.semester === "1, 2"));
  // Spring excludes Autumn-only modules and keeps the shared ones.
  const spring = courses.filter((c) => core.coursePassesFilters(c, core.filtersFromParam("sem-spring")));
  assert.ok(spring.some((c) => c.semester === "1, 2"));
  assert.ok(spring.every((c) => c.semester.split(",").map((s) => s.trim()).includes("2")));
  // Level 3 or lower and Level 4 split the list exactly.
  const low = courses.filter((c) => core.coursePassesFilters(c, core.filtersFromParam("level3")));
  const high = courses.filter((c) => core.coursePassesFilters(c, core.filtersFromParam("level4")));
  assert.equal(low.length + high.length, courses.length);
  assert.ok(low.every((c) => Number(c.code.match(/\d+/)[0][0]) <= 3));
  assert.ok(high.every((c) => Number(c.code.match(/\d+/)[0][0]) >= 4));
  // 10 credits and non-COMP.
  const ten = courses.filter((c) => core.coursePassesFilters(c, core.filtersFromParam("10cr")));
  assert.ok(ten.length > 0 && ten.every((c) => c.credits === 10));
  const nonComp = courses.filter((c) => core.coursePassesFilters(c, core.filtersFromParam("noncomp")));
  assert.ok(nonComp.length > 0 && nonComp.every((c) => !c.code.startsWith("COMP")));
  // Unknown tokens are ignored.
  assert.deepEqual(core.filtersFromParam("bogus,,sem-both"), { sem: "both", kind: "all", credits: "all", level: "all", nonComp: false });
});

test("search opens matching streams, the filter row is wired to the URL, and the count names listings", async () => {
  const app = await read("app.js");
  const html = await read("index.html");
  const ui = await read("ui.js");
  const css = await read("ui.css");

  // Finding 5: a search term expands every stream that has a match.
  const render = functionSource(app, "render");
  assert.match(render, /const isExpanded =\s*timingFilter !== "all" \|\| !!term \|\| examFreeTerm \|\| filtersOn \|\| expanded\.has\(themeObj\.name\);/);
  assert.match(render, /CSNLCore\.coursePassesFilters\(c, listFilters\)/);
  assert.match(render, /const examFreeTerm = CSNLCore\.isExamFreeSearch\(rawTerm\)/);
  assert.match(render, /Showing exam-free modules only/);

  // Finding 8: the filter row exists with every real choice.
  assert.match(html, /id="list-filters"/);
  for (const token of ['data-f="sem" data-v="all"', 'data-f="sem" data-v="1"', 'data-f="sem" data-v="2"', 'data-f="sem" data-v="both"', 'data-f="kind" data-v="core"', 'data-f="kind" data-v="optional"', 'data-f="cr" data-v="5"', 'data-f="cr" data-v="10"', 'data-f="lvl" data-v="4"', 'data-f="lvl" data-v="low"', 'data-f="nc" data-v="1"']) {
    assert.ok(html.includes(token), token);
  }
  for (const label of [">All<", ">Autumn<", ">Spring<", ">Both<", ">Core<", ">Optional<", ">5 cr<", ">10 cr<", ">Level 4<", ">Level 3 or lower<", ">non-COMP<"]) {
    assert.ok(html.includes(label), label);
  }
  assert.match(functionSource(app, "pageUrl"), /f: CSNLCore\.filtersToParam\(listFilters\)/);
  assert.match(functionSource(app, "readUrlParams"), /params\.get\("f"\)/);
  assert.match(functionSource(app, "readUrlParams"), /CSNLCore\.filtersFromParam\(f\)/);
  assert.match(app, /els\.listFilters\.addEventListener\("click"/);
  assert.match(app, /els\.filterClear\.addEventListener\("click"/);
  assert.match(functionSource(app, "renderFilterChips"), /els\.filterClear\.classList\.toggle\("hidden"/);

  // Finding 6: the suggestion list sits in the panel flow, so it cannot cover stream rows.
  assert.match(css, /\.ui-combobox-list\s*\{[^}]*position:\s*static;/);
  assert.doesNotMatch(css, /\.ui-combobox-list\s*\{[^}]*position:\s*absolute;/);
  assert.match(ui, /window\.CSNLSearch/);
  assert.match(ui, /api\.matches\(item, q\)/);
  assert.match(ui, /isExamFreeSearch\(q\)/);

  // Finding 10: singular/plural and both numbers.
  assert.match(render, /module\$\{n === 1 \? "" : "s"\}/);
  assert.match(render, /shownCards !== n \? ` · \$\{shownCards\} listings`/);
  assert.match(render, /shownCards \+= themeObj\.courses\.length/);

  // Finding 11: the placeholder names what is really searched.
  assert.match(html, /placeholder="Search by module name, code, description or initials…"/);
  assert.doesNotMatch(html, /placeholder="Search by module name or code…"/);
});

// ---------------------------------------------------------------------------
// Batch C: module cards and data
// ---------------------------------------------------------------------------

test("card titles come from the CSNL catalogue, with the UCD title only as fallback", async () => {
  const raw = JSON.parse(await read("modules.json"));
  const courses = core.parseCatalogue(raw).flatMap((t) => t.courses);
  assert.equal(courses.find((c) => c.code === "COMP41730").title, "Text Analytics");
  assert.equal(courses.find((c) => c.code === "COMP47670").title, "Data Science in Python (mixed delivery)");
  const app = await read("app.js");
  const title = functionSource(app, "moduleTitle");
  assert.match(title, /const info = moduleInfo\(code\);/);
  assert.ok(title.indexOf("moduleInfo(code)") < title.indexOf("live.get(code)"), "catalogue title is checked before the live title");
  const card = functionSource(app, "renderCourseCard");
  assert.match(card, /<h3><a class="module-link"[^>]*>\$\{esc\(c\.title \|\| moduleTitle\(c\.code\)\)\}<\/a><\/h3>/);
  assert.doesNotMatch(card, /<h3>[^`]*liveTitle\(c\.code\)/);
  // Search suggestions use the same catalogue title.
  assert.match(app, /title: c\.title \|\| moduleTitle\(c\.code\),/);
});

test("assessment components and full descriptions come from the module-page scrape", async () => {
  const app = await read("app.js");
  const funcs = await read("netlify/functions/assessments.js");
  // The scraper keeps components, the full description and a descChecked mark.
  assert.match(funcs, /function parseDescription\(html\)/);
  assert.match(funcs, /descChecked: true/);
  assert.match(app, /if \(Array\.isArray\(r\.components\) && r\.components\.length\) rows\[code\] = r\.components;/);
  assert.match(app, /if \(typeof r\.description === "string" && r\.description\) descriptions\[code\] = r\.description;/);
  // Old stored maps without descChecked get another pass, and the exam data stays.
  assert.match(functionSource(funcs, "needsAnotherPass"), /return entry\.descChecked !== true;/);
  // Cards and the Compare table both ask moduleAssessments().
  const rows = functionSource(app, "moduleAssessments");
  assert.match(rows, /const rows = assessRows\[code\];/);
  const card = functionSource(app, "renderCourseCard");
  assert.match(card, /moduleAssessments\(c\.code\)/);
  const compare = functionSource(app, "renderCompareTable");
  assert.match(compare, /const list = moduleAssessments\(c\);/);
  // The client cache carries both maps and the old cache version is retired.
  assert.match(app, /const LS_ASSESS = "csnlPicker:assessments:v4";/);
  assert.match(functionSource(app, "loadAssessmentsCache"), /descriptions: descriptions && typeof descriptions === "object" \? descriptions : \{\}/);
});

test("the card description expands to the full UCD text per card, and says when there is none", async () => {
  const app = await read("app.js");
  const html = await read("index.html");
  const css = await read("ui.css");
  const card = functionSource(app, "renderCourseCard");
  // Native button with aria-expanded and aria-controls; state keyed by module code.
  assert.match(card, /<button type="button" class="desc-toggle" data-code="\$\{esc\(c\.code\)\}" aria-expanded="\$\{descOpen\}" aria-controls="desc-\$\{esc\(c\.code\)\}">/);
  assert.match(card, /descExpanded\.has\(c\.code\)/);
  assert.match(card, /descExpanded\.add\(c\.code\)/);
  assert.match(card, /descExpanded\.delete\(c\.code\)/);
  assert.match(card, /Show full description/);
  assert.match(card, /Show less/);
  // No description anywhere shows the muted line instead of an empty gap.
  assert.match(card, /<p class="card-desc muted">No description on the UCD list<\/p>/);
  const courses = core.parseCatalogue(JSON.parse(await read("modules.json"))).flatMap((t) => t.courses);
  assert.ok(courses.some((c) => c.code === "COMP41990" && !c.description), "COMP41990 has no description in the catalogue");
  assert.ok(courses.some((c) => c.description && c.description.endsWith("...")), "short descriptions end in an ellipsis");
  assert.match(css, /\.card-desc\.muted\s*\{[^}]*color:/);
  assert.match(css, /\.desc-toggle\s*\{/);
  assert.match(css, /\.desc-toggle:focus-visible/);
  assert.doesNotMatch(html, /No description on the UCD list/);
});

test("notes drop see below and see above pointers without changing other words", async () => {
  const raw = JSON.parse(await read("modules.json"));
  const courses = core.parseCatalogue(raw).flatMap((t) => t.courses);
  const notes = courses.map((c) => c.comments).filter(Boolean);
  assert.equal(core.noteText("Must be taken as a pre-requisite for COMP47950 (see below)"), "Must be taken as a pre-requisite for COMP47950");
  assert.equal(core.noteText("Level 3 module; note, this is a prerequisite for COMP41960 (see below)"), "Level 3 module; note, this is a prerequisite for COMP41960");
  assert.equal(core.noteText("Prerequisite: COMP30940 (see above)"), "Prerequisite: COMP30940");
  assert.equal(core.noteText("See MEEN40670 below."), "See MEEN40670.");
  for (const note of notes) {
    assert.doesNotMatch(core.noteText(note), /\b(?:below|above)\b/i, note);
  }
  for (const note of notes.filter((n) => !/\b(?:below|above)\b/i.test(n))) {
    assert.equal(core.noteText(note), note.replace(/\s+/g, " ").trim(), "unrelated notes keep their wording");
  }
  const app = await read("app.js");
  const card = functionSource(app, "renderCourseCard");
  assert.match(card, /CSNLCore\.noteText\(c\.comments\)/);
  assert.match(card, /\$\{esc\(note\)\}<\/div>/);
});

test("the Prerequisites badge keeps its tooltip title", async () => {
  const app = await read("app.js");
  const card = functionSource(app, "renderCourseCard");
  assert.match(card, /badges\.push\(\{ text: "Prerequisites", cls: "prereq", title: note \|\| c\.comments \}\);/);
  assert.match(card, /<span class="badge ui-badge\$\{b\.cls[^`]*\$\{b\.title \? ` title="\$\{esc\(b\.title\)\}"` : ""\}>/);
});

test("a module in two streams shows one full card and one cross-reference row", async () => {
  const raw = JSON.parse(await read("modules.json"));
  const themes = core.parseCatalogue(raw);
  const streams = new Map();
  let listings = 0;
  for (const t of themes) {
    for (const c of t.courses) {
      listings++;
      const names = streams.get(c.code) || [];
      if (!names.includes(t.theme)) names.push(t.theme);
      streams.set(c.code, names);
    }
  }
  const dups = [...streams].filter(([, names]) => names.length > 1);
  assert.equal(listings, 76);
  assert.equal(streams.size, 69);
  assert.equal(dups.length, 7, "7 modules are listed in two streams");
  assert.ok(dups.every(([, names]) => names.length === 2));
  assert.ok(dups.some(([code]) => code === "COMP41400"));

  const app = await read("app.js");
  const render = functionSource(app, "render");
  assert.match(render, /const firstStream = firstStreamFor\.get\(c\.code\);/);
  assert.match(render, /card = renderAlsoCard\(c, firstStream\);/);
  assert.match(render, /shownCards \+= themeObj\.courses\.length/);
  assert.match(functionSource(app, "renderCourseCard"), /<p class="also-listed">Also listed in/);
  const also = functionSource(app, "renderAlsoCard");
  assert.match(also, /el\.className = "also-card";/);
  assert.doesNotMatch(also, /className = "course-card/);
  assert.match(also, /class="also-jump" data-code="\$\{esc\(c\.code\)\}">Full card<\/a>/);
  assert.match(app, /document\.querySelectorAll\("\.course-card"\)/);
  assert.match(app, /const jump = e\.target\.closest\("\.also-jump"\);/);
});

test("one timetable label is used for the chip, badge, status line and snapshot", async () => {
  const html = await read("index.html");
  const app = await read("app.js");
  const css = await read("ui.css");
  // Chip and guide use the same label as the badge and snapshot.
  assert.match(html, /<button[^>]*class="ts-chip ts-none"[^>]*>No timetable yet <strong/);
  assert.match(html, /<strong>No timetable yet<\/strong> means it has none yet/);
  assert.match(html, /<strong>No timetable yet<\/strong> means it has none yet/);
  assert.doesNotMatch(html, /Not published yet/);
  const card = functionSource(app, "renderCourseCard");
  assert.match(card, /badges\.push\(\{ text: "No timetable yet", cls: "none" \}\);/);
  assert.match(functionSource(app, "renderPlans"), /No timetable yet chip/);
  assert.doesNotMatch(app, /Not published yet/);
  assert.match(core.timingStatus({ live: 12, none: 56, failed: 0, total: 68 }, { semester: "1", time: "18:30" }), /56 no timetable yet/);
});

// ---------------------------------------------------------------------------
// Batch D: compare bar and share links
// ---------------------------------------------------------------------------

test("the compare bar sits outside the layout grid", async () => {
  const html = await read("index.html");
  const css = await read("styles.css");
  const ui = await read("ui.css");
  const topStart = html.indexOf('<div class="layout-top">');
  const modulesStart = html.indexOf('<section id="modules" class="col-modules">');
  assert.ok(topStart > -1 && modulesStart > topStart);
  const barAt = html.indexOf('id="compare-bar"');
  assert.ok(barAt > -1 && barAt < topStart, "the bar comes before .layout-top");
  assert.ok(!html.slice(topStart, modulesStart).includes("compare-bar"), "the bar is not a grid child");
  const barRule = css.slice(css.indexOf(".compare-bar {"), css.indexOf(".compare-bar.hidden"));
  assert.match(barRule, /margin-bottom:/);
  assert.match(barRule, /flex-wrap:\s*wrap/);
  assert.match(ui, /\.cmp-table-title\s*\{[^}]*padding:/);
});

test("module comparison labels say what the feature does", async () => {
  const app = await read("app.js");
  const html = await read("index.html");
  const bar = functionSource(app, "renderCompareBar");
  assert.match(bar, /Compare modules<\/button>/);
  assert.match(bar, /Clear comparison<\/button>/);
  assert.doesNotMatch(bar, />Compare<\/button>/);
  assert.doesNotMatch(bar, />Clear<\/button>/);
  const table = functionSource(app, "renderCompareTable");
  assert.match(table, /<h2 class="cmp-table-title">Compare modules<\/h2>/);
  assert.match(html, /id="compare-table"[^>]*aria-label="Compare modules"/);
  const card = functionSource(app, "renderCourseCard");
  assert.match(card, /aria-label="Compare \$\{esc\(c\.code\)\} \$\{esc\(c\.title \|\| moduleTitle\(c\.code\)\)\}"/);
  assert.match(card, /> compare<\/label>/);
  assert.doesNotMatch(card, /> cmp<\/label>/);
});

test("passed modules travel in the share link and old links still work", async () => {
  const raw = JSON.parse(await read("modules.json"));
  const codes = core.parseCatalogue(raw).flatMap((t) => t.courses.map((c) => c.code));
  assert.ok(codes.includes("COMP41730") && codes.includes("COMP47670"));
  assert.equal(core.passedToParam(["COMP41730", "COMP47670"]), "COMP41730,COMP47670");
  assert.equal(core.passedToParam(["comp41730", " COMP41730 ", "bad", "", null, "COMP41730"]), "COMP41730");
  assert.deepEqual(core.passedFromParam("COMP41730,COMP47670"), ["COMP41730", "COMP47670"]);
  assert.deepEqual(core.passedFromParam("COMP41730, COMP41730, not-a-code,123"), ["COMP41730"]);
  assert.deepEqual(core.passedFromParam("not-a-code,123"), []);
  assert.deepEqual(core.passedFromParam(""), []);
  assert.deepEqual(core.passedFromParam(null), []);
  assert.equal(core.pageQuery({ p: core.passedToParam(["COMP41730", "COMP47670"]) }), "p=COMP41730%2CCOMP47670");
  // Old links carry no p; the parser leaves them alone.
  assert.equal(core.pageQuery({ q: "ai", s: "COMP30960" }), "q=ai&s=COMP30960");

  const app = await read("app.js");
  assert.match(functionSource(app, "pageUrl"), /p: CSNLCore\.passedToParam\(passedModules\)/);
  const readParams = functionSource(app, "readUrlParams");
  assert.match(readParams, /const p = params\.get\("p"\);/);
  assert.match(readParams, /const passed = CSNLCore\.passedFromParam\(p\);/);
  assert.match(readParams, /if \(passed\.length\) passedModules = passed;/);
  assert.match(readParams, /const s = params\.get\("s"\);/);
  assert.equal((app.match(/savePassedModules\(\);\n\s+syncUrl\(\);/g) || []).length, 3, "adding, removing or purging a passed module updates the link");
});

test("sharing an empty plan says what is missing instead of copying a link", async () => {
  const app = await read("app.js");
  const copy = functionSource(app, "copyShareLink");
  assert.match(copy, /if \(!currentSelection\(\)\.length && !passedModules\.length\)/);
  assert.match(copy, /Nothing to share yet - select a module in Available Modules or add a module you have passed, then try again\./);
  assert.ok(copy.indexOf("Nothing to share yet") < copy.indexOf("navigator.clipboard.writeText"), "the guard runs before the copy");
  assert.match(copy, /Link copied - it opens this exact plan\./);
  assert.match(copy, /pageUrl\(\)/);
});

// ---------------------------------------------------------------------------
// Batch E: credits and plan rules
// ---------------------------------------------------------------------------

test("adding a stream's core modules stops at the CSNL caps and says why", async () => {
  const raw = JSON.parse(await read("modules.json"));
  const themes = core.parseCatalogue(raw);
  const courses = themes.flatMap((t) => t.courses);
  const byCode = {};
  for (const c of courses) if (!byCode[c.code]) byCode[c.code] = c;
  const ics = themes.find((t) => /Communication Sciences/.test(t.theme));
  const coreCodes = ics.courses.filter((c) => c.kind === "core").map((c) => c.code);
  assert.equal(coreCodes.length, 12, "the stream really lists 12 core modules");
  const info = (code) => byCode[code] || {};
  const plan = core.coreAddPlan(coreCodes, [], info);
  assert.equal(plan.total, 12);
  assert.equal(plan.add.length, 8, "only the core modules that fit are added");
  assert.equal(plan.stopped.code, "MEEN40670");
  assert.equal(plan.stopped.key, "nonComp");
  assert.equal(plan.stopped.limit, core.LIMITS.maxNonComp);
  assert.equal(plan.stopped.after, 20);
  assert.ok(plan.totals.credits <= core.LIMITS.taught);
  assert.ok(plan.totals.level3 <= core.LIMITS.maxLevel3);
  assert.ok(plan.totals.nonComp <= core.LIMITS.maxNonComp);
  assert.match(core.coreAddStopText(plan.stopped), /non-COMP credits would reach 20 \(limit 15\)/);
  // Once those 8 are selected the button adds nothing more and still says why.
  const again = core.coreAddPlan(coreCodes, plan.add, info);
  assert.equal(again.add.length, 0);
  assert.equal(again.stopped.code, "MEEN40670");
  // A stream that fits under every cap adds all its core modules.
  const ai = themes.find((t) => t.theme === "Artificial Intelligence");
  const aiCores = ai.courses.filter((c) => c.kind === "core").map((c) => c.code);
  const aiPlan = core.coreAddPlan(aiCores, [], info);
  assert.equal(aiPlan.add.length, aiCores.length);
  assert.equal(aiPlan.stopped, null);
  // Taught credits are a cap too: 55 already selected + 5 fits, the next 5 stops.
  const creditInfo = (code) => ({ COMP40004: { credits: 55 }, COMP40001: { credits: 5 }, COMP40002: { credits: 5 } })[code] || {};
  const creditPlan = core.coreAddPlan(["COMP40001", "COMP40002"], ["COMP40004"], creditInfo);
  assert.deepEqual(creditPlan.add, ["COMP40001"]);
  assert.equal(creditPlan.stopped.code, "COMP40002");
  assert.equal(creditPlan.stopped.key, "credits");
  assert.equal(creditPlan.stopped.after, 65);
  assert.match(core.coreAddStopText(creditPlan.stopped), /taught credits would reach 65 \(limit 60\)/);

  const app = await read("app.js");
  const render = functionSource(app, "render");
  assert.match(render, /CSNLCore\.coreAddPlan\(coreCodes/);
  assert.match(render, /add-core-note/);
  assert.match(render, /of \$\{total\} core module/);
  const add = functionSource(app, "addThemeCores");
  assert.match(add, /CSNLCore\.coreAddPlan\(codes/);
  assert.match(add, /Stopped before \$\{plan\.stopped\.code\}/);
  const css = await read("styles.css");
  assert.match(css, /\.add-core-btn:disabled\s*\{[^}]*cursor:\s*not-allowed/);
});

test("the semester credit help states the 30-credit rule and the result plainly", async () => {
  const html = await read("index.html");
  const help = /<p class="plan-hint plan-semester-help">([\s\S]*?)<\/p>/.exec(html)?.[1] || "";
  assert.match(help, /A full-time semester is 30 credits, e\.g\. six 5-credit modules\./);
  assert.match(help, /Under 30 is part-time and over 30 is an overload/);
  assert.match(html, /Pick 30 credits for one full-time semester, or 60 for both semesters\./);
});

test("the target credit control has 30 and 60 presets and keeps its default and typing", async () => {
  const html = await read("index.html");
  const app = await read("app.js");
  const css = await read("styles.css");
  // Existing default and control stay unchanged: blank placeholder, dial input.
  assert.match(html, /data-comet-dial[\s\S]*?id="plan-target"[\s\S]*?placeholder="-"/);
  assert.match(html, /<button type="button" class="btn btn-ghost plan-preset" data-target="30" aria-pressed="false"/);
  assert.match(html, /<button type="button" class="btn btn-ghost plan-preset" data-target="60" aria-pressed="false"/);
  assert.match(html, /aria-label="Target credit presets"/);
  assert.match(app, /els\.planTarget\.value = btn\.dataset\.target;/);
  assert.match(app, /els\.planTarget\.dispatchEvent\(new Event\("input", \{ bubbles: true \}\)\)/);
  assert.match(app, /function syncPlanPresets\(\)/);
  assert.match(css, /\.plan-preset\[aria-pressed="true"\]\s*\{[^}]*background:/);
});

test("level labels read Level 4 or Level 3 on cards, filters and Compare", async () => {
  assert.equal(core.levelLabel("COMP41730"), "Level 4");
  assert.equal(core.levelLabel("COMP30940"), "Level 3");
  assert.equal(core.levelLabel("COMP20001"), "Level 2");
  const raw = JSON.parse(await read("modules.json"));
  const courses = core.parseCatalogue(raw).flatMap((t) => t.courses);
  assert.ok(courses.every((c) => /^Level [234]$/.test(core.levelLabel(c.code))), "every module has a readable level");

  const app = await read("app.js");
  const html = await read("index.html");
  const card = functionSource(app, "renderCourseCard");
  assert.match(card, /CSNLCore\.levelLabel\(c\.code\)/);
  assert.match(card, /meta\.push\(\{ text: CSNLCore\.levelLabel\(c\.code\), title: `UCD module level \$\{lvl\}` \}\);/);
  assert.match(card, /badges\.push\(\{ text: "non-COMP"/);
  const compare = functionSource(app, "renderCompareTable");
  assert.match(compare, /<tr><th>Level<\/th>/);
  assert.match(compare, /CSNLCore\.levelLabel\(c\)/);
  const policy = functionSource(app, "renderPolicyWarning");
  assert.ok(policy.includes('" · Level " + m.level'), "policy chips use the readable level label");
  assert.ok(!policy.includes('" L" + m.level'), "policy chips do not use L3 shorthand");
  assert.match(html, /data-f="lvl" data-v="4"[^>]*>Level 4<\/button>/);
  assert.match(html, /data-f="lvl" data-v="low"[^>]*>Level 3 or lower<\/button>/);
  assert.match(await read("styles.css"), /\.badge\.nc\s*\{[^}]*color:/);
});

test("prerequisite warnings use only the catalogue data and say when it is missing", async () => {
  const raw = JSON.parse(await read("modules.json"));
  const courses = core.parseCatalogue(raw).flatMap((t) => t.courses);
  const byCode = {};
  for (const c of courses) if (!byCode[c.code]) byCode[c.code] = c;
  for (const code of ["COMP47460", "COMP30940", "EEEN40680"]) assert.ok(byCode[code], `${code} is a real CSNL code`);
  // Code prerequisites the catalogue really states.
  assert.deepEqual(core.prereqInfo(byCode.COMP41960).codes, ["COMP30940"]);
  assert.deepEqual(core.prereqInfo(byCode.COMP47950).codes, ["EEEN40680"]);
  const aml = core.prereqInfo(byCode.COMP47590);
  assert.deepEqual(aml.codes, ["COMP47460"]);
  assert.equal(aml.conditional, true);
  assert.equal(aml.detail, "programming");
  // Text-only prerequisites keep UCD's words and invent no code.
  const deep = core.prereqInfo(byCode.COMP47650);
  assert.deepEqual(deep.codes, []);
  assert.equal(deep.detail, "statistics & calculus");
  assert.deepEqual(core.prereqInfo(byCode.COMP41670).codes, []);
  assert.equal(core.prereqInfo(byCode.COMP41670).detail, "object-oriented programming knowledge");
  assert.equal(core.prereqInfo(byCode.COMP31010).detail, "programming");
  // Provider notes are not needs: COMP30940 and EEEN40680 do not need the module they serve.
  assert.equal(core.prereqInfo(byCode.COMP30940).needs, false);
  assert.equal(core.prereqInfo(byCode.EEEN40680).needs, false);
  // Every extracted code exists in the catalogue.
  for (const c of courses) {
    for (const code of core.prereqInfo(c).codes) assert.ok(byCode[code], `${c.code} names unknown prerequisite ${code}`);
  }

  const app = await read("app.js");
  const html = await read("index.html");
  const card = functionSource(app, "renderCourseCard");
  assert.match(card, /CSNLCore\.prereqInfo\(c\)/);
  assert.match(card, /function prereqCardView\(|prereqCardView\(c, prereq/);
  assert.match(card, /class="card-prereq/);
  assert.match(functionSource(app, "prereqCardView"), /The CSNL list gives no module code/);
  assert.match(functionSource(app, "prereqCardView"), /UCD makes the final call/);
  assert.match(functionSource(app, "refreshUI"), /renderPrereqWarning\(\)/);
  assert.match(functionSource(app, "renderPrereqWarning"), /Prerequisite check/);
  assert.match(functionSource(app, "renderPrereqWarning"), /The CSNL list gives no module code/);
  assert.match(html, /id="prereq-warning" class="policy-warning prereq-warning hidden"/);
  const bpCard = functionSource(app, "bestPlanCard");
  assert.match(bpCard, /CSNLCore\.prereqInfo\(moduleInfo\(m\.code\)/);
  assert.match(bpCard, /class="bp-prereq"/);
  assert.match(bpCard, /UCD makes the final call/);
});

test("each best-plan row shows the semester the module runs in", async () => {
  assert.equal(core.semesterLabel(["1"]), "Semester 1");
  assert.equal(core.semesterLabel(["2"]), "Semester 2");
  assert.equal(core.semesterLabel(["1", "2"]), "Semester 1 & 2");
  assert.equal(core.semesterLabel([]), "Semester not listed");
  assert.equal(core.semesterLabel(undefined), "Semester not listed");
  const app = await read("app.js");
  const card = functionSource(app, "bestPlanCard");
  assert.match(card, /<span class="bp-sem">\$\{esc\(planSemesterText\(m\.sems\)\)\}<\/span>/);
  assert.match(functionSource(app, "planSemesterText"), /CSNLCore\.semesterLabel\(sems\)/);
  assert.match(await read("styles.css"), /\.bp-sem\s*\{[^}]*font-family:/);
});

test("passed and add-by-code fields are real comboboxes, and free-text passed codes are kept and labelled", async () => {
  assert.equal(core.isModuleCode("comp30940"), true);
  assert.equal(core.isModuleCode("COMP99999"), true);
  assert.equal(core.isModuleCode("abc"), false);
  assert.equal(core.isModuleCode("COMP12"), false);
  const html = await read("index.html");
  const app = await read("app.js");
  assert.doesNotMatch(html, /best-plan-passed-select/);
  const passedInput = /<input[^>]*id="best-plan-passed-input"[^>]*>/.exec(html)?.[0] || "";
  assert.match(passedInput, /role="combobox"/);
  assert.match(passedInput, /aria-expanded="false"/);
  assert.match(passedInput, /aria-autocomplete="list"/);
  assert.match(passedInput, /aria-controls="best-plan-passed-suggest"/);
  assert.match(html, /<ul id="best-plan-passed-suggest" class="ui-combobox-list" role="listbox"/);
  const addInput = /<input[^>]*id="add-code-input"[^>]*>/.exec(html)?.[0] || "";
  assert.match(addInput, /role="combobox"/);
  assert.match(addInput, /aria-controls="add-code-suggest"/);
  assert.match(html, /<ul id="add-code-suggest" class="ui-combobox-list" role="listbox"/);

  const combo = functionSource(app, "attachModuleCombobox");
  for (const key of ["ArrowDown", "ArrowUp", "Enter", "Escape"]) assert.ok(combo.includes(key), `combobox handles ${key}`);
  assert.match(combo, /aria-expanded/);
  assert.match(combo, /aria-activedescendant/);
  assert.match(combo, /ui-combobox-option/);
  assert.match(combo, /role="option"/);
  const addPassed = functionSource(app, "addPassedModule");
  assert.match(addPassed, /CSNLCore\.isModuleCode\(code\)/);
  assert.match(addPassed, /is not in the current catalogue\. It is saved as passed, but its credits are unknown\./);
  assert.match(functionSource(app, "renderPassedChips"), /not in current catalogue/);
  const purge = functionSource(app, "purgeNonCsnl");
  assert.match(purge, /CSNLCore\.isModuleCode\(clean\)/);
  const keptBlock = purge.slice(purge.indexOf("const keptPassed"), purge.indexOf("if (keptPassed.length"));
  assert.ok(keptBlock.length > 0, "the keptPassed block exists");
  assert.ok(!/csnl\.has/.test(keptBlock), "a valid passed code outside the catalogue is kept");
  const addCode = functionSource(app, "addModuleByCode");
  assert.match(addCode, /CSNLCore\.isModuleCode\(code\)/);
  assert.match(addCode, /is not on UCD's CSNL module list, so its card is not shown\. Check the code or search by title\./);
  assert.match(addCode, /is not a valid module code\. Use letters and 5 digits, for example COMP30960\./);
});

test("best-plan and credit wording is plain and has no stale yet", async () => {
  const app = await read("app.js");
  for (const old of [
    "Read from this page:",
    "It wins on:",
    "no module that is full or not running",
    "combinations found near",
    "No module fits yet.",
    "Nothing recorded yet.",
  ]) {
    assert.ok(!app.includes(old), `app.js must not say: ${old}`);
  }
  assert.match(app, /Using: /);
  assert.match(app, /This plan \$\{esc\(bestPlanWins\(report\)\.join\("\. It "\)\)\}\./);
  assert.match(app, /uses only modules that are running and not full/);
  assert.match(app, /This plan is complete\. It meets every CSNL rule and fits every module you ticked\./);
  assert.match(app, /The semester is set in Clash-free plans\. Change any of these and press the button again\./);
  assert.match(app, /Two plans are equally good\. They have the same clashes and the same class hours\. Pick one:/);
  assert.match(app, /plans found within 5 credits of \$\{target\} credits\./);
  assert.match(app, /A full year is about \$\{TOTAL_YEAR_TARGET\} credits: \$\{taught\} taught plus a \$\{thesis\}-credit thesis\./);
  assert.match(app, /Consider removing a module\./);
  assert.match(app, /You have \$\{total\} credits\. This is under the \$\{TOTAL_YEAR_TARGET\}-credit year target\./);
});

// ---------------------------------------------------------------------------
// Batch F: layout and phone use
// ---------------------------------------------------------------------------

test("focus order follows visual order at every breakpoint through the source DOM", async () => {
  const html = await read("index.html");
  const ui = await read("ui.css");
  const stylesAt = html.search(/href="styles\.css(?:\?[^"]*)?"/);
  const uiAt = html.search(/href="ui\.css(?:\?[^"]*)?"/);
  assert.ok(stylesAt > -1 && uiAt > stylesAt, "ui.css loads after styles.css");
  // No CSS order puts content in a different order from the DOM.
  assert.doesNotMatch(ui, /^\s*order\s*:/m, "no CSS order reorders focusable content");
  const start = ui.indexOf("/* Finding 32:");
  assert.ok(start > -1, "ui.css has the phone layout block");
  const block = ui.slice(start, ui.indexOf("/* Finding 33:", start));
  assert.match(block, /\.layout\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;/);
  const mediaAt = ui.lastIndexOf("@media screen and (max-width: 960px)", start);
  assert.ok(mediaAt > -1 && mediaAt < start, "the block is inside the phone media query");

  // Desktop grid areas still draw timetable top-left, side right, modules below
  // and the compare table across; the DOM now follows that visual sequence.
  assert.match(ui, /\.col-timetable\s*\{\s*grid-area:\s*week;/);
  assert.match(ui, /\.col-modules\s*\{\s*grid-area:\s*modules;/);
  assert.match(ui, /\.col-side\s*\{[^}]*grid-area:\s*side;/);
  assert.match(ui, /#compare-table\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;/);

  const topStart = html.indexOf('<div class="layout-top">');
  assert.ok(topStart > 0, "the layout-top grid exists");
  const topClose = html.indexOf("      </div>\n\n      <!-- Best plan:", topStart);
  assert.ok(topClose > topStart, "layout-top closes before Best plan");
  const top = html.slice(topStart, topClose);
  const columns = [
    '<section id="weekly-timetable" class="col-timetable">',
    '<aside class="col-side">',
    '<section id="modules" class="col-modules">',
    '<section id="compare-table"',
  ];
  let last = -1;
  for (const marker of columns) {
    const at = top.indexOf(marker);
    assert.ok(at > last, `${marker} comes next in the DOM and visual order`);
    last = at;
  }
  const pageOrder = [
    '<div class="layout-top">',
    '<section id="best-plan"',
    '<section id="how-it-works"',
  ];
  last = -1;
  for (const marker of pageOrder) {
    const at = html.indexOf(marker);
    assert.ok(at > last, `${marker} comes next in the page DOM and visual order`);
    last = at;
  }
  assert.ok(html.indexOf('id="compare-bar"') < topStart, "the compare bar sits before the grid in DOM order");
});

test("the phone credits bar is sticky, measured, and clears the last card and footer", async () => {
  const html = await read("index.html");
  const app = await read("app.js");
  const ui = await read("ui.css");
  const barAt = html.indexOf('id="credits-bar"');
  const modulesAt = html.indexOf('<section id="modules" class="col-modules">');
  const listAt = html.indexOf('id="course-list"');
  assert.ok(barAt > modulesAt && barAt < listAt, "the credits bar is inside the module panel, before the list");
  assert.match(html, /<div id="credits-bar" class="credits-bar" role="status" aria-live="polite" aria-label="Selected credits">/);
  assert.match(html, /<strong id="credits-bar-total" class="credits-bar-total">0 credits<\/strong>/);
  assert.match(html, /<span id="credits-bar-marks" class="credits-bar-marks"><\/span>/);

  const summary = functionSource(app, "renderSummary");
  assert.match(summary, /renderCreditsBar\(credits\);/);
  const bar = functionSource(app, "renderCreditsBar");
  assert.match(bar, /els\.creditsBarTotal\.textContent = `\$\{credits\} credits`;/);
  assert.match(bar, /level3 > CSNLCore\.LIMITS\.maxLevel3/);
  assert.match(bar, /nonComp > CSNLCore\.LIMITS\.maxNonComp/);
  assert.match(bar, /els\.creditsBarMarks\.textContent = marks\.length \? `Over \$\{marks\.join\(" · "\)\}` : "";/);
  assert.match(bar, /syncStickyHeights\(\)/);

  const base = ui.slice(ui.indexOf(".credits-bar {\n  display: none;"), ui.indexOf("@media screen and (max-width: 960px)"));
  assert.match(base, /\.credits-bar\s*\{[^}]*display:\s*none;/);
  const block = ui.slice(ui.indexOf("/* Finding 33:"), ui.indexOf("/* Finding 34:", ui.indexOf("/* Finding 33:")));
  assert.match(block, /\.credits-bar\s*\{[^}]*display:\s*flex;[^}]*position:\s*sticky;[^}]*top:\s*var\(--topbar-h, 105px\);[^}]*z-index:\s*46;/);
  assert.match(block, /\.col-modules \.panel\s*\{[^}]*padding-bottom:\s*0;/);
  assert.match(block, /\.col-modules #course-list\s*\{[^}]*padding-bottom:\s*64px;/);
});

test("the sticky bars stack in their own rows and measured heights keep them from overlapping", async () => {
  const app = await read("app.js");
  const ui = await read("ui.css");
  const sync = functionSource(app, "syncStickyHeights");
  assert.match(sync, /--topbar-h/);
  assert.match(sync, /--credits-bar-h/);
  assert.match(sync, /--compare-bar-h/);
  assert.match(sync, /el\.offsetHeight/);
  assert.match(functionSource(app, "renderCompareBar"), /syncStickyHeights\(\);/);
  assert.match(app, /new ResizeObserver\(syncStickyHeights\)/);
  const block = ui.slice(ui.indexOf("/* Finding 34:"), ui.indexOf("/*Finding 35", ui.indexOf("/* Finding 34:")));
  assert.match(block, /\.compare-bar\s*\{[^}]*top:\s*calc\(var\(--topbar-h, 105px\) \+ var\(--credits-bar-h, 48px\)\);[^}]*z-index:\s*45;/);
  assert.match(block, /\.timing-summary[\s\S]*?top:\s*calc\(var\(--topbar-h, 105px\) \+ var\(--credits-bar-h, 48px\) \+ var\(--compare-bar-h, 0px\)\);[^}]*z-index:\s*44;/);
  assert.match(block, /flex-wrap:\s*wrap;[^}]*overflow:\s*visible;/);
  assert.match(block, /scroll-padding-top:\s*calc\(var\(--topbar-h, 105px\) \+ var\(--credits-bar-h, 48px\) \+ var\(--compare-bar-h, 0px\) \+ 60px\)/);
  assert.match(block, /\.course-card,[\s\S]*?scroll-margin-top:/);
});

test("phone controls in ui.css all keep at least a 44px tap target", async () => {
  const ui = await read("ui.css");
  const start = ui.indexOf("/* Finding 35:");
  assert.ok(start > -1, "ui.css has the phone tap-target block");
  const open = ui.indexOf("{", ui.indexOf("@media screen and (max-width: 960px)", ui.lastIndexOf("@media screen and (max-width: 960px)", start) > -1 ? 0 : 0));
  // Parse from the screen-only phone block that contains the Finding 35 marker.
  const mediaAt = ui.lastIndexOf("@media screen and (max-width: 960px)", start);
  assert.ok(mediaAt > -1, "Finding 35 sits inside the phone media query");
  const bodyStart = ui.indexOf("{", mediaAt);
  let depth = 0;
  let end = -1;
  for (let i = bodyStart; i < ui.length; i += 1) {
    if (ui[i] === "{") depth += 1;
    if (ui[i] === "}") {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  assert.ok(end > bodyStart, "the phone block closes");
  const clean = ui.slice(bodyStart + 1, end).replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const selector of match[1].split(",")) rules.push({ selector: selector.trim(), body: match[2] });
  }
  const bodyFor = (selector) => rules.filter((r) => r.selector === selector).map((r) => r.body);
  const floor = (selector, property) => {
    let value = 0;
    for (const body of bodyFor(selector)) {
      const m = new RegExp(`(?:^|[;\\s])${property}:\\s*([0-9.]+)px`).exec(body);
      if (m) value = Math.max(value, Number(m[1]));
    }
    return value;
  };
  const heightAtLeast = (selector, min = 44) => {
    const h = Math.max(floor(selector, "min-height"), floor(selector, "height"));
    assert.ok(h >= min, `${selector} must be at least ${min}px high on a phone, got ${h}px`);
  };
  const widthAtLeast = (selector, min = 44) => {
    const w = Math.max(floor(selector, "min-width"), floor(selector, "width"));
    assert.ok(w >= min, `${selector} must be at least ${min}px wide on a phone, got ${w}px`);
  };
  for (const selector of [".btn", ".icon-btn", ".ui-dialog-close", ".input", ".search", ".plan-target", ".filter-chip", ".ts-chip", ".theme-toggle", ".offering", ".cmp-pick", ".module-link", ".note a.note-link", ".footnote a", ".cmp-table a", ".ui-combobox-option", ".add-core-btn", ".im-trigger", ".stp-value", ".ui-tab", ".summary-item .s-x", ".pref.squish-switch"]) {
    heightAtLeast(selector);
  }
  for (const selector of [".btn", ".icon-btn", ".ui-dialog-close", ".filter-chip", ".filter-clear", ".ts-chip", ".cmp-pick", ".footnote a", ".fn-links a", ".cmp-table a", ".im-trigger", ".stp-value"]) {
    widthAtLeast(selector);
  }
  const sem = bodyFor(".sem-chip").join("");
  assert.match(sem, /min-height:\s*46px/);
  assert.match(sem, /min-width:\s*46px/);
  assert.match(bodyFor(".offering input[type=\"checkbox\"]").join(""), /width:\s*44px;[^}]*height:\s*44px/);
  assert.match(bodyFor(".cmp-pick input[type=\"checkbox\"]").join(""), /width:\s*44px;[^}]*height:\s*44px/);
  assert.match(bodyFor(".cmp-pick input[type=\"checkbox\"]").join(""), /appearance:\s*none/);
  assert.match(bodyFor('.stp[data-stp-size="sm"]').join(""), /--stp-btn:\s*44px/);
  assert.match(bodyFor(".glide-select__menu").join(""), /--gs-row:\s*44px/);
  assert.match(bodyFor(".module-link").join(""), /margin-block:\s*-14px/);
  assert.match(bodyFor(".note a.note-link").join(""), /margin-block:\s*-14px/);
  assert.match(bodyFor(".footnote a").join(""), /margin-block:\s*-14px/);
});

test("bracket shortcuts focus the visible module card they step to and skip text fields", async () => {
  const app = await read("app.js");
  const html = await read("index.html");
  const card = functionSource(app, "renderCourseCard");
  assert.match(card, /card\.tabIndex = -1;/);
  const handlerStart = app.indexOf('document.addEventListener("keydown"');
  assert.ok(handlerStart > -1);
  const handler = app.slice(handlerStart, app.indexOf("// Fills the print-only header", handlerStart));
  assert.ok(handler.includes('["checkbox", "radio", "button", "submit", "reset"].includes((e.target.type || "").toLowerCase())'), "checkboxes and buttons do not count as typing");
  assert.match(handler, /const typing = !control && \(tag === "input" \|\| tag === "textarea" \|\| tag === "select" \|\| e\.target\.isContentEditable\);/);
  assert.ok(handler.includes('if (typing || e.ctrlKey || e.metaKey || e.altKey || !(e.key === "[" || e.key === "]")) return;'));
  assert.match(handler, /const activeCard = document\.activeElement\?\.closest\?\.\("\.course-card"\);/);
  assert.match(handler, /target\.focus\(\{ preventScroll: true \}\);/);
  assert.match(handler, /target\.scrollIntoView\(\{ block: "center" \}\);/);
  assert.match(html, /Step to the previous or next visible module card\. Works when you are not typing in a field\./);
});

test("the compare checkbox has a readable screen-reader label and keeps its visible look", async () => {
  const app = await read("app.js");
  const card = functionSource(app, "renderCourseCard");
  assert.match(card, /<label class="cmp-pick" title="Add to compare modules">/);
  assert.match(card, /aria-label="Compare \$\{esc\(c\.code\)\} \$\{esc\(c\.title \|\| moduleTitle\(c\.code\)\)\}"/);
  assert.match(card, /> compare<\/label>/);
  assert.doesNotMatch(card, /aria-label="Add \$\{esc\(c\.title/);
  assert.ok(!card.includes("cmp</label>"));
});

// ---------------------------------------------------------------------------
// Batch G: polish and truthfulness (findings 20, 22, 38, 39, 41, 42, 43)
// ---------------------------------------------------------------------------

test("G38: the loader clears once the module list paints and timings load behind it", async () => {
  const app = await read("app.js");
  const html = await read("index.html");
  const wait = functionSource(app, "waitForFirstPaint");
  assert.match(wait, /requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => resolve\(\)\)\)/);
  const finish = functionSource(app, "finishBoot");
  assert.ok(!finish.includes("100%"), "finishBoot must not force a fake 100%");
  assert.ok(!finish.includes("bootFill"), "finishBoot must not change the progress fill");
  assert.ok(!finish.includes("bootPercent"), "finishBoot must not change the count pill");
  const init = app.slice(app.indexOf("(async function init()"), app.indexOf("// Keep timings current from here on"));
  assert.match(
    init,
    /refreshUI\(\);\s*await waitForFirstPaint\(\);\s*finishBoot\(\);\s*setLoadingStatus\("Loading live timings from UCD\."\);\s*fetchAllTimings\(false\)\.catch/,
    "a fresh visit paints the catalogue first and streams timings in behind it"
  );
  const afterCatalogue = init.slice(init.indexOf("await fetchCatalogueData();"));
  assert.ok(
    afterCatalogue.indexOf("await waitForFirstPaint();") > 0,
    "the catalogue paint still waits for a frame before the loader clears"
  );
  assert.match(init, /setBootCached\(cachedCount, totalModules\);\s*els\.bootSub\.textContent = `Loaded \$\{cachedCount\} saved timetables\. Checking UCD for changes/);
  const boot = html.slice(html.indexOf('id="boot-screen"'), html.indexOf('id="boot-retry"'));
  assert.ok(!boot.includes("100%"), "the boot markup must not start at a fake 100%");
  assert.ok(!app.includes('bootFill.style.width = "100%"'));
  assert.ok(!app.includes('bootPercent.textContent = "100%"'));
});

test("G39: boot progress shows real module and timing counts, never a fake percentage", async () => {
  const app = await read("app.js");
  const html = await read("index.html");
  const load = functionSource(app, "setBootLoading");
  assert.ok(load.includes("Module list: loading… Timings: waiting"));
  const timings = functionSource(app, "setBootTimings");
  assert.ok(timings.includes("Math.round((done / safeTotal) * 100)"));
  assert.ok(timings.includes("els.bootPercent.textContent = `${done} / ${safeTotal}`;"));
  assert.ok(timings.includes("Timings fetched: ${done} of ${safeTotal}"));
  assert.ok(timings.includes("Module list: ${safeTotal} module${safeTotal === 1 ? \"\" : \"s\"}"));
  const cached = functionSource(app, "setBootCached");
  assert.ok(cached.includes("Timings cached: ${safeCached} of ${safeTotal}"));
  assert.ok(cached.includes("els.bootPercent.textContent = `${safeCached} / ${safeTotal}`;"));
  assert.ok(cached.includes("Checking UCD…"));
  const fetchStart = app.indexOf("async function fetchAllTimings(");
  const fetchEnd = app.indexOf("\n}\n", fetchStart);
  const fetchSrc = app.slice(fetchStart, fetchEnd);
  assert.ok(fetchSrc.includes("setBootTimings(done, total);"));
  assert.ok(fetchSrc.includes("${done}/${total}"));
  assert.ok(fetchSrc.includes("class timings from UCD… 0/${total}"), "a reload must reset the progress text to a real 0 of the total");
  assert.ok(!fetchSrc.includes("100%"), "fetch progress must come from the real batch count");
  assert.ok(!fetchSrc.includes("bootPercent"), "fetch progress must not write a raw percentage");
  assert.match(html, /<div id="boot-percent" class="boot-percent" aria-hidden="true">Loading<\/div>/);
  assert.match(html, /<span id="boot-count-text">Module list: loading… Timings: waiting<\/span>/);
});

test("G41: the footer keeps student trust links and drops internal developer files", async () => {
  const html = await read("index.html");
  const footer = html.match(/<div class="footnote">[\s\S]*?<\/div>/);
  assert.ok(footer, "the page must keep its footnote");
  const text = footer[0];
  for (const link of ["About", "Contact", "Privacy"]) {
    assert.ok(text.includes(`>${link}</a>`), `the footnote must keep ${link}`);
  }
  assert.ok(!text.includes("Sitemap") && !text.includes("/sitemap.xml"), "sitemap.xml is a file, not a student link");
  assert.ok(!text.includes("Agent guide") && !text.includes("/llms.txt"), "llms.txt is a file, not a student link");
});

test("G42: the reload button says it reloads the module list and timings from UCD for this page", async () => {
  const app = await read("app.js");
  const html = await read("index.html");
  const button = html.match(/<button id="refresh-btn"[\s\S]*?<\/button>/);
  assert.ok(button, "the reload button must exist");
  assert.ok(button[0].includes("Reload list + timings"));
  assert.ok(button[0].includes('title="Reload the module list and class timings from UCD for this page"'));
  assert.ok(button[0].includes('aria-label="Reload list + timings from UCD for this page"'));
  assert.ok("Reload list + timings from UCD for this page".includes("Reload list + timings"), "the visible label is part of the accessible name");
  assert.ok(!html.includes("Refresh Timings"));
  const start = app.indexOf("async function reloadModuleListAndTimings()");
  assert.ok(start > -1, "reloadModuleListAndTimings must exist");
  const reload = app.slice(start, app.indexOf('els.refreshBtn.addEventListener("click"', start));
  assert.ok(reload.includes('setLoadingStatus("Reloading module list and timings from UCD…")'));
  assert.ok(reload.includes("const data = await fetchCatalogueData();"));
  assert.ok(reload.includes("applyCatalogue(data);"));
  assert.ok(reload.includes("purgeNonCsnl();"));
  assert.ok(reload.includes("await fetchAllTimings(true);"));
  assert.ok(!reload.includes("fetchAllTimings(true).catch"), "reload must await the full result");
  assert.match(app, /els\.refreshBtn\.addEventListener\("click", \(\) => reloadModuleListAndTimings\(\)\);/);
  const fetchCat = app.slice(app.indexOf("async function fetchCatalogueData()"), app.indexOf("// Both shapes - the committed array"));
  assert.ok(fetchCat.includes("await fetch(CATALOGUE_URL)"));
  assert.ok(fetchCat.includes('await fetch("modules.json")'));
  const apply = functionSource(app, "applyCatalogue");
  assert.ok(apply.includes("catalogue.length = 0;"));
  assert.ok(apply.includes("csnlSet = null;"));
  assert.match(app, /els\.refreshBtn\.disabled = true;/);
  assert.match(app, /els\.refreshBtn\.disabled = false;/);
});

test("G43: Independent, not UCD appears once in visible page copy", async () => {
  const app = await read("app.js");
  const html = await read("index.html");
  assert.equal((html.match(/Independent, not UCD/g) || []).length, 1);
  assert.equal((html.match(/not an official UCD/gi) || []).length, 0);
  assert.ok(html.includes('<p class="masthead-lede">Pick your CSNL modules, see real class times from UCD\'s General Reference Timetable and keep the week clash-free. Independent, not UCD.</p>'));
  assert.ok(!app.includes("not an official UCD service"), "freshness text must not repeat the independence line");
  assert.ok(!html.includes("an independent planner"), "the guide must not repeat the independence line");
  const guide = html.slice(html.indexOf('id="how-it-works"'), html.indexOf("</details>", html.indexOf('id="how-it-works"')));
  assert.ok(guide.includes("It cannot register you for modules."));
});

test("G20: the exam-free chip shows checking and partial-failure states from real data only", async () => {
  const app = await read("app.js");
  const html = await read("index.html");
  assert.match(html, /<button[^>]*class="ts-chip ts-examfree checking"[^>]*data-ts="examfree"[^>]*aria-pressed="false"[^>]*title="Checking UCD module pages for final exams…"[^>]*>Exam-free <strong class="ts-count"[^>]*>…<\/strong><\/button>/);
  assert.ok(!/class="ts-chip ts-examfree hidden"/.test(html), "the chip must show its checking state, not hide");
  assert.match(html, /<p id="exam-free-note" class="exam-free-note hidden" role="status" aria-live="polite"><\/p>/);
  assert.ok(app.includes("let examMapFailed = false;"));
  const summary = functionSource(app, "renderTimingSummary");
  assert.ok(summary.includes("chip.classList.toggle(\"checking\", !examMapLoaded);"));
  assert.ok(summary.includes("chip.classList.toggle(\"partial\", examMapLoaded && examMapFailed);"));
  assert.ok(summary.includes("countEl.textContent = \"…\";"));
  assert.ok(summary.includes("Checking UCD module pages for final exams…"));
  assert.ok(summary.includes("The Exam-free filter works when this check finishes."));
  assert.ok(summary.includes("Could not check UCD module pages for final exams. Exam-free uses timetable exam rows only. Reload the page to try again."));
  assert.ok(summary.includes("chip.classList.remove(\"hidden\");"));
  const isExam = functionSource(app, "isExamFreeModule");
  assert.ok(isExam.includes("if (!examMapLoaded) return false;"));
  assert.ok(isExam.includes("if (!examMapFailed && examMap && examMap[code]) return false;"));
  assert.ok(isExam.includes("return !moduleHasExam(data);"));
  const catchPart = app.slice(app.indexOf("// Service unavailable: keep the real timetable-row signal only"), app.indexOf("function renderTimingNotice", app.indexOf("// Service unavailable: keep the real timetable-row signal only")));
  assert.ok(catchPart.includes("examMap = null;"));
  assert.ok(catchPart.includes("examMapFailed = true;"));
  assert.ok(!catchPart.includes("map[code] = true;"), "a failed check must not snapshot an empty timetable");
  assert.ok(app.includes("No exam-free modules found in timetable exam rows. Exam data is partial; reload the page to try again."));
  assert.ok(app.includes("Checking UCD module pages for final exams… This can take a few seconds."));
});

test("G22: add-by-code wording says what it does, what a valid code is and what happens off-list", async () => {
  const app = await read("app.js");
  const html = await read("index.html");
  assert.match(html, /aria-label="Find a module on the CSNL list by code"/);
  assert.match(html, /placeholder="CSNL code, e.g. COMP30960"/);
  assert.match(html, /aria-describedby="add-code-hint add-code-error"/);
  assert.match(html, /id="add-code-btn"[^>]*title="Open this module's card in the list\. This does not add the module\.">Open module<\/button>/);
  assert.ok(html.includes("Enter a CSNL module code (letters and 5 digits, e.g. COMP30960) and press Open module."));
  assert.ok(html.includes("It opens the module's card; it does not add it to your selection."));
  assert.ok(html.includes("An off-list code shows an error."));
  const add = functionSource(app, "addModuleByCode");
  assert.ok(add.includes("is not a valid module code. Use letters and 5 digits, for example COMP30960."));
  assert.ok(add.includes("is not on UCD's CSNL module list, so its card is not shown. Check the code or search by title."));
  assert.ok(!add.includes("Only modules from UCD's CSNL streams page can be added."));
  assert.ok(!add.includes("esc(rawCode"), "the error helper uses textContent, so the code must not be HTML-escaped twice");
});

// ---------------------------------------------------------------------------
// Continuous audit: follow-ups, accessibility, 390/320 layout, states, copy
// ---------------------------------------------------------------------------

test("audit: the reload button visible label is part of its accessible name", async () => {
  const html = await read("index.html");
  const button = html.match(/<button id="refresh-btn"[\s\S]*?<\/button>/);
  assert.ok(button);
  const aria = button[0].match(/aria-label="([^"]+)"/);
  assert.ok(aria, "the button has an aria-label");
  assert.ok(aria[1].includes("Reload list + timings"), "axe label-content-name-mismatch must stay fixed");
});

test("audit: the credits counter has a role that supports its aria-label", async () => {
  const html = await read("index.html");
  assert.match(html, /<span id="total-credits" class="credits-badge" role="status" aria-live="polite" data-animated-counter>/);
});

test("audit: compare needs two modules, explains why, moves focus and has a shortcut", async () => {
  const app = await read("app.js");
  const html = await read("index.html");
  const bar = functionSource(app, "renderCompareBar");
  assert.ok(bar.includes("const ready = comparePick.size >= 2;"));
  assert.ok(bar.includes("Pick at least 2 modules to compare."));
  assert.ok(bar.includes('${ready ? "" : " disabled"}>Compare modules</button>'));
  const click = app.slice(app.indexOf('els.compareBar.addEventListener("click"'), app.indexOf("// --- keyboard pass"));
  assert.ok(click.includes("els.compareTable.focus({ preventScroll: true });"));
  assert.ok(click.includes('if (!els.compareTable.classList.contains("hidden"))'));
  assert.match(html, /<section id="compare-table" class="compare-table hidden" tabindex="-1" aria-label="Compare modules">/);
  assert.match(html, /<dt><kbd>C<\/kbd><\/dt><dd>Jump to the Compare modules button when 2 or more modules are picked to compare\.<\/dd>/);
  const keys = app.slice(app.indexOf("// --- keyboard pass"), app.indexOf("// Fills the print-only header"));
  assert.ok(keys.includes('e.key.toLowerCase() === "c"'));
  assert.ok(keys.includes("if (go && !go.disabled)"));
  assert.ok(keys.includes('["checkbox", "radio", "button", "submit", "reset"].includes((e.target.type || "").toLowerCase())'), "shortcuts must still work while a compare checkbox has focus");
});

test("audit: the animated counter no longer hijacks the analytics chart .ac class", async () => {
  const counterCss = await read("animated-counter.css");
  const counterJs = await read("animated-counter.js");
  const chartCss = await read("analytics-chart.css");
  assert.doesNotMatch(counterCss, /^\.ac\s*\{/m, "no bare .ac host rule may leak into the chart");
  assert.match(counterCss, /\.ac-counter\s*\{/);
  assert.ok(counterJs.includes("host.classList.add('ac-counter');"));
  assert.doesNotMatch(counterJs, /host\.classList\.add\('ac'\)/);
  assert.match(chartCss, /^\.ac\s*\{[^}]*display:\s*block;/m);
});

test("audit4: reload gives keyboard focus back to the Reload button only when focus was not moved away", async () => {
  const app = await read("app.js");
  const src = functionSource(app, "reloadModuleListAndTimings");
  async function runReload(moveAway) {
    const doc = { body: { tag: "BODY" }, activeElement: null };
    const btn = {
      _disabled: false,
      focusCalls: 0,
      focus(opts) { this.focusCalls++; this.focusOpts = opts; doc.activeElement = this; },
    };
    Object.defineProperty(btn, "disabled", {
      get() { return this._disabled; },
      set(v) {
        this._disabled = v;
        if (v && doc.activeElement === btn) doc.activeElement = doc.body;
      },
    });
    doc.activeElement = btn;
    const fn = new Function(
      "els", "document", "setLoadingStatus", "fetchCatalogueData", "applyCatalogue", "purgeNonCsnl", "refreshUI", "fetchAllTimings", "lastAutoRefresh", "setErrorStatus",
      `return (async ${src});`
    )(
      { refreshBtn: btn }, doc, () => {}, async () => ({}), () => {}, () => {}, () => {},
      async () => { if (moveAway) doc.activeElement = { tag: "OTHER" }; }, { v: 0 }, () => {}
    );
    await fn();
    return { btn, doc };
  }
  const stayed = await runReload(false);
  assert.equal(stayed.btn.disabled, false);
  assert.equal(stayed.btn.focusCalls, 1, "focus returns to the reload button after it is re-enabled");
  assert.deepEqual(stayed.btn.focusOpts, { preventScroll: true });
  assert.equal(stayed.doc.activeElement, stayed.btn);
  const moved = await runReload(true);
  assert.equal(moved.btn.focusCalls, 0, "a visitor who moved on keeps their new focus");
  assert.equal(moved.doc.activeElement.tag, "OTHER");
});

test("audit4: the committed fallback list matches UCD's current CSNL page", async () => {
  const raw = JSON.parse(await read("modules.json"));
  const themes = core.parseCatalogue(raw);
  const courses = themes.flatMap((t) => t.courses);
  const unique = new Map(courses.map((c) => [c.key, c]));
  assert.equal(themes.length, 5);
  assert.equal(courses.length, 76);
  assert.equal(unique.size, 69);
  assert.equal([...unique.values()].reduce((sum, c) => sum + c.credits, 0), 385);
  assert.ok(unique.has("COMP47480"), "Contemporary Software Development is on the real UCD list");
  assert.ok(!unique.has("EEEN40280"), "EEEN40280 is not on the current UCD CSNL page");
});

test("audit3: stepper.js has no defined-but-never-called setBusy helper", async () => {
  const stepper = await read("stepper.js");
  assert.doesNotMatch(stepper, /function setBusy\b/);
  assert.doesNotMatch(stepper, /data-stp-busy/);
});

test("audit: the level chart follows a resize after a re-render and keeps its hidden tooltip inside the box", async () => {
  const chartSrc = await read("analytics-chart.js");
  const observed = [];
  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attributes = {};
      this._className = "";
      this._text = "";
      this._clientWidth = 0;
      const self = this;
      this.classList = {
        add(...names) {
          const set = new Set(self._className.split(/\s+/).filter(Boolean));
          names.forEach((n) => set.add(n));
          self._className = [...set].join(" ");
        },
        remove(...names) {
          const set = new Set(self._className.split(/\s+/).filter(Boolean));
          names.forEach((n) => set.delete(n));
          self._className = [...set].join(" ");
        },
        contains: (name) => self._className.split(/\s+/).includes(name),
      };
      this.style = {
        setProperty(k, v) { self.style[k] = v; },
        getPropertyValue(k) { return self.style[k] || ""; },
      };
    }
    set className(v) { this._className = v; }
    get className() { return this._className; }
    set textContent(v) { this._text = String(v); }
    get textContent() { return this._text; }
    get firstChild() { return this.children[0] || null; }
    get clientWidth() { return this._clientWidth; }
    get offsetWidth() { return this.classList.contains("ac-tip") ? 68 : 100; }
    get offsetHeight() { return 30; }
    appendChild(child) { this.children.push(child); return child; }
    removeChild(child) { const i = this.children.indexOf(child); if (i !== -1) this.children.splice(i, 1); return child; }
    setAttribute(k, v) { this.attributes[k] = String(v); if (k === "class") this._className = String(v); }
    getAttribute(k) { return this.attributes[k] ?? null; }
    hasAttribute(k) { return k in this.attributes; }
    addEventListener() {}
    _find(selector) {
      const cls = selector.slice(1);
      for (const child of this.children) {
        if (child.classList.contains(cls)) return child;
        const found = child._find(selector);
        if (found) return found;
      }
      return null;
    }
    querySelector(selector) { return this._find(selector); }
  }
  class FakeResizeObserver {
    constructor(cb) { this.cb = cb; this.targets = []; this.disconnected = false; observed.push(this); }
    observe(el) { this.targets.push(el); }
    disconnect() { this.disconnected = true; }
  }
  const doc = {
    readyState: "complete",
    activeElement: null,
    body: { matches: () => false, querySelectorAll: () => [] },
    contains: () => true,
    createElement: (tag) => new FakeEl(tag),
    createElementNS: (ns, tag) => new FakeEl(tag),
    addEventListener() {},
  };
  const win = {
    document: doc,
    ResizeObserver: FakeResizeObserver,
    matchMedia: () => ({ matches: true }),
    getComputedStyle: () => ({ paddingLeft: "0", paddingRight: "0", getPropertyValue: (k) => (k === "--ac-height" ? "118px" : "") }),
    requestAnimationFrame: () => 0,
  };
  new Function("window", chartSrc)(win);
  const host = new FakeEl("div");
  host._clientWidth = 328; // built at 390 px phone width
  win.AnalyticsChart.render(host, [{ label: "Level 1", value: 5 }, { label: "Level 4", value: 305 }], { label: "credits by level" });
  assert.equal(host.querySelector(".ac-svg").getAttribute("viewBox"), "0 0 328 118");
  // Another selection re-renders the same host, then the viewport narrows.
  win.AnalyticsChart.render(host, [{ label: "Level 1", value: 0 }, { label: "Level 4", value: 380 }], { label: "credits by level" });
  host._clientWidth = 258; // 320 px phone width
  const live = observed.filter((ro) => !ro.disconnected);
  assert.equal(live.length, 1, "only the observer for the current chart may stay connected");
  live.forEach((ro) => ro.cb([]));
  assert.equal(host.querySelector(".ac-svg").getAttribute("viewBox"), "0 0 258 118");
  const tipX = parseFloat(host.querySelector(".ac-tip").style.getPropertyValue("--ac-x"));
  assert.ok(tipX <= 258 - 34 - 2 + 0.1, `hidden tooltip x ${tipX} must stay inside the 258 px chart`);
});

test("audit: phone CSS wraps long stream labels, status chips and the 320 px action row", async () => {
  const css = await read("styles.css");
  const ui = await read("ui.css");
  const narrow = css.slice(css.indexOf("@media (max-width: 720px)"));
  assert.match(narrow, /\.theme-label\s*\{[^}]*white-space:\s*normal;[^}]*overflow:\s*visible;[^}]*text-overflow:\s*clip;/);
  assert.match(ui, /\.timing-summary,\n  \.timing-summary\[data-rubber-segment\]\s*\{[^}]*flex-wrap:\s*wrap;[^}]*overflow:\s*visible;/);
  assert.match(css, /@media \(max-width: 360px\)\s*\{\s*\.timetable-tools \.row\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(css, /\.timetable-tools #clear-btn,\s*\.timetable-tools #delete-timetable-btn\s*\{[^}]*flex:\s*1 1 100%;/);
});

test("audit: failure copy leaves the Retry word to the button", async () => {
  const app = await read("app.js");
  const fail = functionSource(app, "friendlyFailure");
  assert.doesNotMatch(fail, /Retry/, "the adjacent Retry button is the only Retry label");
  assert.match(functionSource(app, "renderCourseCard"), /<button class="retry-module" data-code="\$\{esc\(c\.code\)\}">Retry<\/button>/);
});

test("audit: the UCD list date is written with a month name, not DD/MM/YYYY", async () => {
  const app = await read("app.js");
  const src = functionSource(app, "formatUcdDate");
  const formatUcdDate = new Function(`return (${src});`)();
  assert.equal(formatUcdDate("11/09/2026"), "11 Sep 2026");
  assert.equal(formatUcdDate("10/12/2026"), "10 Dec 2026");
  assert.equal(formatUcdDate("2026-12-23"), "2026-12-23");
  assert.equal(formatUcdDate(""), "");
  const fresh = functionSource(app, "renderDataFreshness");
  assert.ok(fresh.includes("formatUcdDate(serviceHealth.pageUpdated)"));
  assert.ok(app.includes("formatUcdDate(catalogueMeta.pageUpdated)"));
});

test("audit: doc pages and agent copy use the current reload label and plain wording", async () => {
  const about = await read("about.html");
  const contact = await read("contact.html");
  const privacy = await read("privacy.html");
  const agent = await read("functions/_agent-docs.js");
  const html = await read("index.html");
  for (const [name, text] of [["about.html", about], ["contact.html", contact], ["privacy.html", privacy], ["functions/_agent-docs.js", agent], ["index.html", html]]) {
    assert.ok(!text.includes("Refresh Timings"), `${name} must not name the old button label`);
  }
  assert.ok(about.includes("from 5 to 120 credits"));
  assert.ok(!about.includes("at any 5–120 credit target"));
  assert.ok(contact.includes("Suggestions</strong> tab in the side panel"));
  assert.ok(html.includes("Tick modules below and press Find my best plan."));
});

test("audit: doc page footers keep student links and drop internal files", async () => {
  for (const name of ["about.html", "contact.html", "privacy.html"]) {
    const html = await read(name);
    const footer = html.slice(html.indexOf('<footer class="doc-footnote">'));
    assert.ok(footer.length > 0, `${name} has a footer`);
    assert.ok(!footer.includes("Sitemap") && !footer.includes("/sitemap.xml"), `${name} footer must not link sitemap.xml`);
    assert.ok(!footer.includes("Agent guide") && !footer.includes("/llms.txt"), `${name} footer must not link llms.txt`);
  }
});

test("audit: unused legacy CSS selectors are removed", async () => {
  const css = await read("styles.css");
  const ui = await read("ui.css");
  for (const dead of [".import-label", ".ni-field", ".pref .ni ", ".cs-progress-tag", ".off-note", ".ui-badge.accent"]) {
    assert.ok(!css.includes(dead) && !ui.includes(dead), `${dead.trim()} must be gone`);
  }
});

// ---------------------------------------------------------------------------
// Audit pass 2: keyboard focus after picking, wrapping long names, dead CSS
// ---------------------------------------------------------------------------

test("audit2: picking an offering with the keyboard keeps focus on that checkbox", async () => {
  const app = await read("app.js");
  const toggle = functionSource(app, "toggleOffering");
  assert.ok(toggle.includes("els.courseList.contains(focused)"));
  assert.ok(toggle.includes("focused.matches('input[type=\"checkbox\"]:not(.cmp-toggle)')"));
  assert.ok(toggle.includes("const restoreFocus ="));
  assert.ok(toggle.includes("data-code=\"${CSS.escape(restoreFocus.code)}\""));
  assert.ok(toggle.includes("data-key=\"${CSS.escape(restoreFocus.key)}\""));
  assert.ok(toggle.includes("if (target) target.focus({ preventScroll: true });"));
  // The restore runs after the re-render that replaced the checkbox.
  const restoreAt = toggle.indexOf("target.focus({ preventScroll: true })");
  const refreshAt = toggle.indexOf("refreshUI();");
  assert.ok(refreshAt > -1 && restoreAt > refreshAt, "focus is restored after refreshUI()");
});

test("audit2: phone combobox suggestions wrap long module names", async () => {
  const ui = await read("ui.css");
  const block = ui.slice(ui.indexOf(".ui-combobox-option .cb-title {"), ui.indexOf(".ui-combobox-option .cb-code {"));
  assert.match(block, /white-space:\s*normal;/);
  assert.match(block, /overflow:\s*visible;/);
  assert.match(block, /text-overflow:\s*clip;/);
  assert.ok(!/white-space:\s*nowrap/.test(block), "long names must not be cut with an ellipsis");
});

test("audit2: the 320 px card code column wraps inside the card", async () => {
  const css = await read("styles.css");
  const block = css.slice(css.indexOf(".card-code-col {"), css.indexOf(".course-card h3 {"));
  assert.match(block, /flex-wrap:\s*wrap;/);
  assert.match(block, /max-width:\s*100%;/);
});

test("audit2: unused doc-rule CSS is removed", async () => {
  const pages = await read("pages.css");
  assert.ok(!pages.includes(".doc-rule"));
  const ui = await read("ui.css");
  // These two stay: the design contract test in redesign.test.mjs requires them.
  assert.ok(ui.includes(".ui-label"));
  assert.ok(ui.includes(".ui-select"));
});

test("mobile speed: timing batches coalesce into one visible refresh", async () => {
  const app = await read("app.js");
  const fetchStart = app.indexOf("async function fetchAllTimings(");
  const fetchEnd = app.indexOf("\n}\n", fetchStart);
  const fetchSrc = app.slice(fetchStart, fetchEnd);
  assert.ok(
    fetchSrc.includes('if (els.bootScreen.classList.contains("done")) scheduleVisibleRefresh();'),
    "a visible page schedules a throttled refresh per batch"
  );
  const schedule = functionSource(app, "scheduleVisibleRefresh");
  assert.ok(schedule.includes("setTimeout("), "batch refreshes coalesce behind a timer");
  assert.ok(schedule.includes("refreshUI();"), "the timer paints the timings");
  assert.ok(!/setProgress\(\);\s*refreshUI\(\);/.test(fetchSrc), "no unguarded per-batch refresh");
  assert.match(
    fetchSrc,
    /await Promise\.all\(workers\);[\s\S]*?await retryFailedTimings\(toFetch\);[\s\S]*?progressEl\.classList\.add\("hidden"\);\s*refreshUI\(\);/,
    "the final refresh after all timings (and failed-code retries) must still render the page"
  );
  const init = app.slice(app.indexOf("(async function init()"), app.indexOf("// Keep timings current from here on"));
  assert.ok(init.includes("if (cachedCount > 0) refreshUI();"), "cached visits still paint before the loader clears");
  assert.ok(!/purgeNonCsnl\(\);\s*refreshUI\(\);/.test(init), "the fresh branch paints after the catalogue arrives");
});

test("timing count: a partial timetable response is failed and retried, never counted as no timetable", async () => {
  const app = await read("app.js");
  const fetchStart = app.indexOf("async function fetchAllTimings(");
  const fetchEnd = app.indexOf("\n}\n", fetchStart);
  const fetchSrc = app.slice(fetchStart, fetchEnd);
  assert.ok(fetchSrc.includes("const errors = json.errors || {};"), "the proxy errors map is read");
  assert.ok(
    fetchSrc.includes('reason: errors[code] || "No response from UCD for this module."'),
    "a code missing from results is reported as a failed load with its real reason"
  );
  assert.ok(fetchSrc.includes("failed: true"), "a missing or errored code is marked failed");
  assert.ok(!fetchSrc.includes('live.set(code, { found: false, reason: "Unavailable" })'), "missing codes must not become no-timetable");
  assert.ok(fetchSrc.includes("await retryFailedTimings(toFetch);"), "failed codes get one retry pass");
  const retry = functionSource(app, "retryFailedTimings");
  assert.ok(retry.includes('fetchBatch([code], true)'), "the retry is one fresh single-code request");
  assert.ok(functionSource(app, "failedTimingCodes").includes("d && d.failed"), "only failed codes are retried");
  const retrySingle = functionSource(app, "retryModule");
  assert.ok(retrySingle.includes("(json.errors && json.errors[code]) || \"Unavailable\""), "a manual retry uses the proxy error too");
});

// ---------------------------------------------------------------------------
// Calendar export: UCD dates map to the real class day (RFC 5545 VEVENT)
// ---------------------------------------------------------------------------

test("ics: a real Thursday COMP41760 class starts on 10 Sep 2026, not 11 Sep", () => {
  // UCD's own values for Artificial / Human Intelligence Lecture (Autumn 2026/27).
  const cls = {
    type: "LEC", typeLabel: "Lecture", day: "Thu", startTime: "11:00", endTime: "11:50",
    firstDate: "10 Sep 2026", lastDate: "26 Nov 2026", location: "G-08.AG",
  };
  const now = new Date(2026, 11, 24, 7, 30, 0);
  const out = core.icsEvent(cls, { title: "Artificial / Human Intelligence", code: "COMP41760" }, now, "uid@csnl-picker");
  assert.match(out, /^BEGIN:VEVENT\r\n/);
  assert.match(out, /DTSTART:20260910T110000\r\n/);
  assert.match(out, /DTEND:20260910T115000\r\n/);
  // 10 Sep 2026 and 26 Nov 2026 are both Thursdays.
  assert.equal(new Date(2026, 8, 10).getDay(), 4);
  assert.equal(new Date(2026, 10, 26).getDay(), 4);
  assert.match(out, /RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20261126T115000\r\n/);
  assert.ok(!out.includes("20260911"), "must not land on Friday 11 Sep");
  assert.ok(!out.includes("20261127"), "the last meeting must not roll to Friday 27 Nov");
  // Floating local DTSTART pairs with a floating UNTIL, not a UTC "Z".
  assert.ok(!/UNTIL=\d{8}T\d{6}Z/.test(out), "UNTIL must not be UTC against a floating DTSTART");
  assert.match(out, /DTSTAMP:20261224T073000Z\r\n/, "DTSTAMP is UTC");
  assert.match(out, /SUMMARY:Artificial \/ Human Intelligence Lecture\r\n/);
  assert.match(out, /LOCATION:G-08\.AG\r\n/);
  assert.match(out, /END:VEVENT$/);
});

test("ics: weekday arithmetic handles a first date earlier in the week and a week-end last date", () => {
  // Week starts Monday 7 Sep 2026; a Thursday class meets 10 Sep, and the last
  // day of its week (Wed 9 Sep) still maps back to that Thursday for the end.
  const cls = { typeLabel: "Practical", day: "Thu", startTime: "12:00", endTime: "12:50", firstDate: "07 Sep 2026", lastDate: "09 Sep 2026" };
  const out = core.icsEvent(cls, { title: "One week only", code: "TEST00010" }, new Date(2026, 11, 24), "u@x");
  assert.match(out, /DTSTART:20260910T120000\r\n/);
  assert.match(out, /DTEND:20260910T125000\r\n/);
  assert.ok(!out.includes("RRULE"), "a single meeting has no weekly rule");
});

test("ics: no first date or unknown weekday means no event, never an invented date", () => {
  assert.equal(core.icsEvent({ day: "Thu", startTime: "11:00", endTime: "11:50", firstDate: "" }, { title: "x", code: "X" }, new Date()), "");
  assert.equal(core.icsEvent({ day: "Funday", startTime: "11:00", endTime: "11:50", firstDate: "10 Sep 2026" }, { title: "x", code: "X" }, new Date()), "");
  assert.equal(core.icsEvent(null, null, new Date()), "");
});
