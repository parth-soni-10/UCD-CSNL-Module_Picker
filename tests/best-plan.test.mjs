/**
 * Best-plan solver tests for CSNL Module Picker.
 *
 *   node --test tests/best-plan.test.mjs
 *
 * The engine is pure, so each case is a small fixture: the four cases that
 * matter (a normal plan, two equal plans, no complete plan, a full module)
 * plus the programme rules it must never break.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { findBestPlan } = require("../best-plan.js");

const slot = (day, startTime, endTime, type = "LEC", weeks = [1, 2, 3, 4]) => ({
  day,
  startTime,
  endTime,
  type,
  weeks,
});

const mod = (code, credits, classes, extra = {}) => ({
  code,
  title: `Module ${code}`,
  credits,
  level: Number(code.replace(/\D/g, "").charAt(0)) || 4,
  sems: ["1"],
  classes,
  ...extra,
});

const offering = (day, startTime, endTime, type, group) => ({
  ...slot(day, startTime, endTime, type),
  offering: group,
});

const base = (over = {}) => ({
  programme: "CSNL",
  semester: "1",
  targetCredits: 10,
  needed: [],
  passed: [],
  modules: [],
  ...over,
});

test("a normal case fills the credits with no clash", () => {
  const report = findBestPlan(
    base({
      needed: ["COMP40003"],
      modules: [
        mod("COMP40001", 5, [slot("Mon", "10:00", "11:00")], { core: true }),
        mod("COMP40002", 5, [slot("Mon", "10:00", "11:00")]),
        mod("COMP40003", 5, [slot("Tue", "10:00", "12:00")]),
        mod("COMP40004", 5, [slot("Wed", "09:00", "10:00")]),
        mod("COMP40005", 5, [slot("Thu", "14:00", "15:00")]),
      ],
    })
  );

  assert.equal(report.ok, true);
  assert.equal(report.complete, true);
  assert.equal(report.plan.credits, 10);
  assert.equal(report.plan.clashes, 0);
  assert.ok(report.required.includes("COMP40003"));
  assert.ok(report.plan.modules.some((m) => m.code === "COMP40003"));
  // COMP40001 and COMP40002 clash, so no plan may hold both.
  const codes = report.plan.modules.map((m) => m.code);
  assert.ok(!(codes.includes("COMP40001") && codes.includes("COMP40002")), codes.join(","));
  // Two hours of class a week for the needed module, one for the partner.
  assert.equal(report.plan.hours, 3);
  assert.equal(report.blockingRule, null);
  for (const m of report.plan.modules) assert.ok(m.reason && m.reason.length > 5, m.code);
  assert.ok(report.ms < 1000, `took ${report.ms}ms`);
});

test("two equally good plans are both returned, not hidden", () => {
  const report = findBestPlan(
    base({
      targetCredits: 10,
      modules: [
        mod("COMP40101", 5, [slot("Mon", "10:00", "11:00")]),
        mod("COMP40102", 5, [slot("Tue", "10:00", "11:00")]),
        mod("COMP40103", 5, [slot("Wed", "10:00", "11:00")]),
        mod("COMP40104", 5, [slot("Thu", "10:00", "11:00")]),
      ],
    })
  );

  assert.equal(report.complete, true);
  assert.equal(report.tie, true);
  assert.ok(report.alternate, "a second equal plan must be offered");
  assert.equal(report.alternate.clashes, report.plan.clashes);
  assert.equal(report.alternate.hours, report.plan.hours);
  const first = report.plan.modules.map((m) => m.code).sort().join(",");
  const second = report.alternate.modules.map((m) => m.code).sort().join(",");
  assert.notEqual(first, second);
});

test("a full module is never planned and is named as the blocker", () => {
  const report = findBestPlan(
    base({
      needed: ["COMP40201"],
      modules: [
        mod("COMP40201", 5, [slot("Mon", "10:00", "11:00")], { full: true }),
        mod("COMP40202", 5, [slot("Tue", "10:00", "11:00")]),
        mod("COMP40203", 5, [slot("Wed", "10:00", "11:00")]),
      ],
    })
  );

  assert.equal(report.complete, false);
  assert.ok(report.ok, "the closest plan is still shown");
  assert.ok(!report.plan.modules.some((m) => m.code === "COMP40201"), "a full module must not appear");
  assert.equal(report.missing[0].code, "COMP40201");
  assert.match(report.blockingRule, /COMP40201 is full/);
});

test("with too few credits available the closest plan is shown and the blocker named", () => {
  const report = findBestPlan(
    base({
      targetCredits: 30,
      modules: [
        mod("COMP40301", 5, [slot("Mon", "10:00", "11:00")]),
        mod("COMP40302", 5, [slot("Tue", "10:00", "11:00")]),
      ],
    })
  );

  assert.equal(report.ok, true);
  assert.equal(report.complete, false);
  assert.equal(report.plan.credits, 10);
  assert.match(report.blockingRule, /only 10 credits/);
});

test("the programme rules are never broken", () => {
  const report = findBestPlan(
    base({
      targetCredits: 30,
      modules: [
        mod("COMP40401", 5, [slot("Mon", "10:00", "11:00")]),
        mod("COMP40402", 5, [slot("Tue", "10:00", "11:00")]),
        mod("STAT40403", 5, [slot("Wed", "10:00", "11:00")]),
        mod("STAT40404", 5, [slot("Thu", "10:00", "11:00")]),
        mod("COMP30405", 10, [slot("Fri", "10:00", "12:00")]),
        mod("COMP40406", 5, [slot("Fri", "14:00", "15:00")]),
      ],
    })
  );

  const level3 = report.plan.modules
    .filter((m) => m.level <= 3)
    .reduce((sum, m) => sum + m.credits, 0);
  const nonComp = report.plan.modules
    .filter((m) => !m.code.startsWith("COMP"))
    .reduce((sum, m) => sum + m.credits, 0);
  assert.ok(level3 <= 20, `level 3 credits: ${level3}`);
  assert.ok(nonComp <= 15, `non-COMP credits: ${nonComp}`);
});

test("credits already passed count toward the Level 3 limit", () => {
  const report = findBestPlan(
    base({
      targetCredits: 20,
      passed: ["COMP30001"],
      passedModules: [{ code: "COMP30001", credits: 15, level: 3 }],
      modules: [
        mod("COMP40001", 10, [slot("Mon", "10:00", "11:00")]),
        mod("COMP40002", 10, [slot("Tue", "10:00", "11:00")]),
        mod("COMP30002", 10, [slot("Wed", "10:00", "11:00")]),
      ],
    })
  );

  const level3 = report.plan.modules
    .filter((m) => m.level <= 3)
    .reduce((sum, m) => sum + m.credits, 0);
  assert.equal(level3, 0, "15 passed level-3 credits leave 5, so a 10-credit level-3 module cannot fit");
  assert.equal(report.plan.credits, 20);
  assert.equal(report.complete, true);
});

test("a module that does not run in the chosen semester is not planned", () => {
  const report = findBestPlan(
    base({
      semester: "2",
      targetCredits: 5,
      modules: [
        mod("COMP40501", 5, [slot("Mon", "10:00", "11:00")], { sems: ["1"] }),
        mod("COMP40502", 5, [slot("Tue", "10:00", "11:00")], { sems: ["2"] }),
      ],
    })
  );

  assert.deepEqual(report.plan.modules.map((m) => m.code), ["COMP40502"]);
  assert.equal(report.complete, true);
});

test("passed modules are not offered again", () => {
  const report = findBestPlan(
    base({
      targetCredits: 10,
      passed: ["COMP40601"],
      modules: [
        mod("COMP40601", 5, [slot("Mon", "10:00", "11:00")]),
        mod("COMP40602", 5, [slot("Tue", "10:00", "11:00")]),
        mod("COMP40603", 5, [slot("Wed", "10:00", "11:00")]),
      ],
    })
  );

  assert.ok(!report.plan.modules.some((m) => m.code === "COMP40601"));
  assert.equal(report.plan.credits, 10);
});

test("a clashing timetable still gets a clash-free plan when one exists", () => {
  const report = findBestPlan(
    base({
      targetCredits: 10,
      modules: [
        mod("COMP40701", 5, [slot("Mon", "10:00", "12:00")]),
        mod("COMP40702", 5, [slot("Mon", "11:00", "13:00")]),
        mod("COMP40703", 5, [slot("Tue", "10:00", "11:00")]),
      ],
    })
  );

  assert.equal(report.plan.clashes, 0);
  assert.deepEqual(report.plan.modules.map((m) => m.code).sort(), ["COMP40701", "COMP40703"]);
});

test("a real-sized module list is solved well under a second", () => {
  const modules = [];
  for (let i = 1; i <= 54; i++) {
    const code = `COMP4${String(1000 + i).padStart(4, "0")}`;
    const day = ["Mon", "Tue", "Wed", "Thu", "Fri"][i % 5];
    const hour = 9 + (i % 6);
    modules.push(mod(code, 5, [slot(day, `${hour}:00`, `${hour + 1}:00`)]));
  }
  const started = process.hrtime.bigint();
  const report = findBestPlan(base({ targetCredits: 60, modules }));
  const ms = Number(process.hrtime.bigint() - started) / 1e6;

  assert.equal(report.complete, true);
  assert.equal(report.plan.credits, 60);
  assert.equal(report.plan.clashes, 0);
  assert.ok(ms < 1000, `took ${ms.toFixed(0)}ms`);
});

test("the page carries the button and still explains itself with no script", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const start = html.indexOf('id="best-plan"');
  const end = html.indexOf('id="best-plan-results"');
  const panel = html.slice(start, end);

  assert.ok(start > 0 && end > start, "the best-plan panel is missing");
  assert.match(panel, /<button id="best-plan-btn"[^>]*>Find my best plan<\/button>/);
  assert.match(panel, /at most 20 credits at Level 3 or below/);
  assert.match(panel, /<noscript>/);
  assert.doesNotMatch(panel, /\sstyle="/, "no inline styles: the CSP allows none");
  assert.match(html, /<script src="best-plan\.js(?:\?v=[0-9a-f]{10})?" defer><\/script>/);
});

test("two finals in one slot are a clash, exactly like two classes", () => {
  // UCD labels each sitting with its own module's week number, so the week
  // lists do not meet even though the slot does. Day, time and trimester are
  // what make it a clash - a student cannot sit two finals at once.
  const report = findBestPlan(
    base({
      targetCredits: 10,
      needed: ["COMP40001", "COMP40002"],
      modules: [
        mod("COMP40001", 5, [slot("Fri", "11:00", "12:50", "EXAM", [6])], { core: true }),
        mod("COMP40002", 5, [slot("Fri", "11:00", "12:50", "EXAM", [7])]),
      ],
    })
  );

  assert.equal(report.complete, false, "a plan with two finals in one slot is not complete");
  assert.equal(report.plan.clashes, 1, "the colliding finals count as one clash");
  assert.match(report.blockingRule || "", /clash/i);
});

test("two finals at different times, or in different trimesters, stay clean", () => {
  const cases = [
    ["different times", slot("Fri", "11:00", "12:50", "EXAM", [6]), slot("Fri", "14:00", "15:50", "EXAM", [7])],
    ["different trimesters", slot("Fri", "11:00", "12:50", "EXAM", [6]), slot("Fri", "11:00", "12:50", "EXAM", [30])],
    ["different days", slot("Fri", "11:00", "12:50", "EXAM", [6]), slot("Thu", "11:00", "12:50", "EXAM", [7])],
  ];
  for (const [label, a, b] of cases) {
    const report = findBestPlan(
      base({
        targetCredits: 10,
        needed: ["COMP40001", "COMP40002"],
        modules: [
          mod("COMP40001", 5, [a], { core: true }),
          mod("COMP40002", 5, [b]),
        ],
      })
    );
    assert.equal(report.complete, true, `${label}: the plan is complete`);
    assert.equal(report.plan.clashes, 0, `${label}: no clash`);
  }
});

test("a final still never clashes with a class, so other verdicts do not move", () => {
  // COMP47790 in the live data carries a TUT and an EXAM at Fri 11:00; the
  // tutorial is not cancelled by the final, so that is not a clash.
  const report = findBestPlan(
    base({
      targetCredits: 10,
      needed: ["COMP40001", "COMP40002"],
      modules: [
        mod("COMP40001", 5, [slot("Fri", "11:00", "12:00", "TUT", [7])], { core: true }),
        mod("COMP40002", 5, [slot("Fri", "11:00", "12:50", "EXAM", [7])]),
      ],
    })
  );

  assert.equal(report.plan.clashes, 0, "a sitting against a class is not a clash");
});

test("when every plan clashes, the closest is shown and marked incomplete", () => {
  const report = findBestPlan(
    base({
      targetCredits: 10,
      modules: [
        mod("COMP40801", 5, [slot("Mon", "10:00", "12:00")]),
        mod("COMP40802", 5, [slot("Mon", "10:00", "12:00")]),
      ],
    })
  );

  assert.equal(report.complete, false);
  assert.equal(report.plan.clashes, 1);
  assert.match(report.blockingRule, /clash/);
});

test("a multi-session module applies every session, so a practical clash is found", () => {
  // COMP41760-style: a lecture and a practical, both required. The other
  // module only clashes with the practical; dropping the practical used to
  // hide this clash.
  const report = findBestPlan(
    base({
      targetCredits: 10,
      needed: ["COMP40001", "COMP40002"],
      modules: [
        mod("COMP40001", 5, [
          slot("Thu", "11:00", "11:50", "LEC"),
          slot("Thu", "12:00", "12:50", "PRA"),
        ]),
        mod("COMP40002", 5, [slot("Thu", "12:00", "13:00", "LEC")]),
      ],
    })
  );

  assert.equal(report.complete, false, "the practical clash makes the plan incomplete");
  assert.ok(report.plan.clashes >= 1);
  assert.match(report.blockingRule || "", /clash/i);
});

test("a multi-session module fits when all its sessions fit", () => {
  const report = findBestPlan(
    base({
      targetCredits: 10,
      needed: ["COMP40001", "COMP40002"],
      modules: [
        mod("COMP40001", 5, [
          slot("Thu", "11:00", "11:50", "LEC"),
          slot("Thu", "12:00", "12:50", "PRA"),
        ]),
        mod("COMP40002", 5, [slot("Thu", "13:00", "14:00", "LEC")]),
      ],
    })
  );

  assert.equal(report.complete, true);
  assert.equal(report.plan.clashes, 0);
  assert.equal(report.plan.hours, 2.7, "lecture + practical + partner lecture");
});

test("parallel offerings: the solver picks the offering that does not clash", () => {
  const report = findBestPlan(
    base({
      targetCredits: 10,
      needed: ["COMP40001", "COMP40002"],
      modules: [
        mod("COMP40001", 5, [
          offering("Mon", "10:00", "11:00", "TUT", "1"),
          offering("Wed", "10:00", "11:00", "TUT", "2"),
        ]),
        mod("COMP40002", 5, [slot("Mon", "10:00", "11:00", "LEC")]),
      ],
    })
  );

  assert.equal(report.complete, true, "the Wed tutorial avoids the Mon clash");
  assert.equal(report.plan.clashes, 0);
  assert.equal(report.plan.hours, 2, "one tutorial is attended, not both");
});

test("parallel offerings: no complete plan when every offering clashes", () => {
  const report = findBestPlan(
    base({
      targetCredits: 15,
      needed: ["COMP40001", "COMP40002", "COMP40003"],
      modules: [
        mod("COMP40001", 5, [
          offering("Mon", "10:00", "11:00", "TUT", "1"),
          offering("Wed", "10:00", "11:00", "TUT", "2"),
        ]),
        mod("COMP40002", 5, [slot("Mon", "10:00", "11:00", "LEC")]),
        mod("COMP40003", 5, [slot("Wed", "10:00", "11:00", "LEC")]),
      ],
    })
  );

  assert.equal(report.complete, false);
  assert.ok(report.plan.clashes >= 1);
});

test("two meetings of one offering are both required, not alternatives", () => {
  const report = findBestPlan(
    base({
      targetCredits: 10,
      needed: ["COMP40001", "COMP40002"],
      modules: [
        mod("COMP40001", 5, [
          offering("Mon", "10:00", "11:00", "LEC", "1"),
          offering("Tue", "10:00", "11:00", "LEC", "1"),
        ]),
        mod("COMP40002", 5, [slot("Mon", "10:00", "11:00", "LEC")]),
      ],
    })
  );

  assert.equal(report.complete, false, "the Monday lecture in offering 1 clashes");
  assert.ok(report.plan.clashes >= 1);
});

test("with no class times anywhere the engine returns no plan modules", () => {
  const report = findBestPlan(
    base({
      modules: [
        mod("COMP40501", 5, [], { core: true }),
        mod("COMP40502", 5, []),
      ],
    })
  );
  assert.equal(report.ok, false);
  assert.equal(report.complete, false);
  assert.equal(report.plan.modules.length, 0, "a module with no class rows is never planned");
  assert.equal(report.plan.credits, 0);
});
